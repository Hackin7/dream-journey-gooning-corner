// Local TTS and imported clips share one audio playback / lip-sync path.
export function createSpeech({ setMouth, ready }) {
  const $ = id => document.getElementById(id);
  const synth = window.speechSynthesis;
  let voices = [], utterance, speaking = false, started = 0, context, source, analyser, samples;
  let generation = 0, clip = null, amount = 0, lastNow = 0, pending = null;
  let localState = 'loading', serverBusy = false, requesting = false;
  let playDone = null; // resolves the promise returned by play()
  const allowLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  if (!allowLocal) {
    $('speechEngine').value = 'browser';
    if ($('localVoiceControls')) $('localVoiceControls').hidden = true;
    localState = 'offline';
  }
  const local = () => allowLocal && $('speechEngine').value === 'local';
  const status = text => { $('speechStatus').textContent = text; };
  function buttons() {
    $('speakText').disabled = !ready() || requesting || (local() ? localState !== 'ready' || serverBusy : !voices.length);
    $('voiceSel').disabled = local();
    $('voiceEmotion').disabled = !local();
    $('voiceModel').disabled = !local() || requesting;
    $('playClip').disabled = !clip || !ready();
  }
  function refreshVoices() {
    const previous = $('voiceSel').value;
    voices = synth ? synth.getVoices().filter(v => /^ja(?:-|_)/i.test(v.lang)) : [];
    $('voiceSel').replaceChildren(...voices.map(v => new Option(v.name, v.voiceURI)));
    if (voices.some(v => v.voiceURI === previous)) $('voiceSel').value = previous;
    if (!voices.length) $('voiceSel').add(new Option('No Japanese voice installed', ''));
    buttons();
  }
  async function checkServer() {
    try {
      const response = await fetch('/api/status', { signal: AbortSignal.timeout(4000), cache: 'no-store' });
      if (!response.ok) throw new Error('Unavailable');
      const data = await response.json();
      localState = data.state; serverBusy = data.busy;
      const models = data.models || { original: 'Original GPT-SoVITS' };
      const model = $('voiceModel'), signature = JSON.stringify(models);
      if (model.dataset.models !== signature) {
        const prior = model.value;
        model.replaceChildren(...Object.entries(models).map(([id, label]) => new Option(label, id)));
        if (Object.hasOwn(models, prior)) model.value = prior;
        model.dataset.models = signature;
      }
      const stylesResponse = await fetch('/api/voice-styles', { signal: AbortSignal.timeout(4000), cache: 'no-store' });
      if (stylesResponse.ok) {
        const { styles } = await stylesResponse.json();
        const picker = $('voiceEmotion'), previous = picker.value;
        const signature = JSON.stringify(styles);
        if (picker.dataset.styles !== signature) {
          picker.replaceChildren(...styles.map(s => new Option(s.label, s.id)));
          if (styles.some(s => s.id === previous)) picker.value = previous;
          picker.dataset.styles = signature;
        }
      }
      $('localVoiceStatus').textContent = data.busy ? 'Voice model is generating audio…' : data.message;
    } catch {
      localState = 'offline'; serverBusy = false;
      $('localVoiceStatus').textContent = 'Local voice unavailable. Start ./start-voice.ps1 and open http://localhost:9870.';
    }
    buttons();
  }
  function disconnectAudio() {
    if (source) { source.onended = null; source.stop(); source.disconnect(); source = null; }
    if (analyser) { analyser.disconnect(); analyser = null; }
    amount = 0; setMouth(0);
    finishPlay();
  }
  function finishPlay() { const done = playDone; playDone = null; done?.(); }
  function stop() {
    generation++; pending?.abort(); pending = null; requesting = false;
    speaking = false;
    if (utterance) { utterance.onend = utterance.onerror = utterance.onstart = null; utterance = null; synth.cancel(); }
    disconnectAudio(); status('Ready.'); buttons();
  }
  async function unlockAudio() {
    context ||= new AudioContext();
    await context.resume();
  }
  async function playAudio(bytes, token) {
    const buffer = await context.decodeAudioData(bytes);
    if (token !== generation) return;
    analyser = context.createAnalyser(); analyser.fftSize = 1024;
    samples = new Float32Array(analyser.fftSize);
    source = context.createBufferSource(); source.buffer = buffer;
    source.connect(analyser); analyser.connect(context.destination);
    source.onended = () => { source.disconnect(); source = null; analyser.disconnect(); analyser = null; amount = 0; setMouth(0); status('Finished.'); finishPlay(); };
    source.start(); status('Playing · audio-driven lip movement');
  }
  $('speakText').onclick = async () => {
    stop();
    const text = $('speechText').value.trim();
    if (!text || !ready()) { status('Enter Japanese text first.'); return; }
    if (local()) {
      const token = generation;
      const controller = new AbortController(); pending = controller;
      const timer = setTimeout(() => controller.abort(), 120000);
      requesting = true; buttons(); status('Generating local voice…');
      try {
        await unlockAudio(); // Unlock during the click, before waiting for synthesis.
        if (token !== generation) return;
        const response = await fetch('/api/tts', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
          body: JSON.stringify({ text, speed: +$('speechRate').value, style: $('voiceEmotion').value, model: $('voiceModel').value })
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          throw new Error(data.error || `Voice server returned ${response.status}`);
        }
        const bytes = await response.arrayBuffer();
        if (token !== generation) return;
        await playAudio(bytes, token);
      } catch (e) {
        if (token === generation) status(e.name === 'AbortError' ? 'Generation timed out. GPU work may still be finishing; try again shortly.' : 'Speech failed: ' + e.message);
      } finally {
        clearTimeout(timer);
        if (token === generation) { pending = null; requesting = false; checkServer(); }
      }
      return;
    }
    const voice = voices.find(v => v.voiceURI === $('voiceSel').value);
    if (!voice) { status('Choose an installed Japanese voice.'); return; }
    utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice; utterance.lang = 'ja-JP'; utterance.rate = +$('speechRate').value;
    utterance.onstart = () => { speaking = true; started = performance.now(); status('Speaking · approximate lip timing'); };
    utterance.onend = () => { speaking = false; setMouth(0); status('Finished.'); utterance = null; };
    utterance.onerror = e => { speaking = false; setMouth(0); status('Speech failed: ' + e.error); utterance = null; };
    status('Starting speech…'); synth.speak(utterance);
  };
  $('stopSpeech').onclick = () => { const wasPending = requesting; stop(); if (wasPending) status('Stopped. The local model may finish the current calculation in the background.'); };
  $('speechEngine').onchange = () => { stop(); buttons(); };
  $('speechRate').oninput = () => { $('rateValue').value = $('speechRate').value; };
  $('speechAudio').onchange = () => { stop(); clip = $('speechAudio').files[0] || null; buttons(); };
  $('playClip').onclick = async () => {
    stop(); const token = generation;
    if (!clip || !ready()) return;
    try {
      await unlockAudio(); status('Decoding clip…');
      const bytes = await clip.arrayBuffer();
      if (token !== generation) return;
      await playAudio(bytes, token);
    } catch (e) { if (token === generation) { stop(); status('Could not play audio: ' + e.message); } }
  };
  synth?.addEventListener('voiceschanged', refreshVoices);
  refreshVoices();
  let poll = null;
  if (allowLocal) {
    checkServer();
    poll = setInterval(checkServer, 3000);
  }
  addEventListener('pagehide', () => { if (poll) clearInterval(poll); stop(); });
  return {
    stop,
    // Play WAV/MP3 bytes with audio-driven lip-sync; resolves when playback ends or is stopped.
    async play(bytes) {
      stop();
      const token = generation;
      const done = new Promise((resolve) => { playDone = resolve; });
      try { await unlockAudio(); await playAudio(bytes, token); } catch { finishPlay(); }
      if (!source) finishPlay();
      return done;
    },
    loaded() { refreshVoices(); status('Ready. Type Japanese text or choose a voice clip.'); },
    tick(now) {
      const dt = lastNow ? Math.min(0.1, Math.max(0, now - lastNow)) : 1 / 60;
      lastNow = now;
      let target = 0;
      if (analyser) {
        analyser.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
        target = Math.min(1, Math.max(0, (rms - 0.012) * 9));
      } else if (speaking) {
        const phase = (now * 1000 - started) / 1000 * +$('speechRate').value;
        const syllable = 0.5 - 0.5 * Math.cos(phase * 14);
        const cadence = 0.45 + 0.55 * (0.5 - 0.5 * Math.cos(phase * 4.3));
        target = syllable * cadence * 0.85;
      }
      const rate = target > amount ? 14 : 9;
      amount += (target - amount) * (1 - Math.exp(-dt * rate));
      if (speaking || analyser || amount > 0.001) setMouth(amount);
    },
    isActive: () => speaking || !!analyser
  };
}
