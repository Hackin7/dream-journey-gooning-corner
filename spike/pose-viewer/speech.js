// Speech lifecycle is independent of the pose editor. Browser TTS does not expose PCM.
export function createSpeech({ setMouth, ready }) {
  const $ = id => document.getElementById(id);
  const synth = window.speechSynthesis;
  let voices = [], utterance, speaking = false, started = 0, context, source, analyser, samples;
  let generation = 0, clip = null, amount = 0;
  const status = text => { $('speechStatus').textContent = text; };
  function refreshVoices() {
    const previous = $('voiceSel').value;
    voices = synth ? synth.getVoices().filter(v => /^ja(?:-|_)/i.test(v.lang)) : [];
    $('voiceSel').replaceChildren(...voices.map(v => new Option(v.name, v.voiceURI)));
    if (voices.some(v => v.voiceURI === previous)) $('voiceSel').value = previous;
    if (!voices.length) $('voiceSel').add(new Option('No Japanese voice installed', ''));
    $('speakText').disabled = !voices.length || !ready();
  }
  function stop() {
    generation++;
    speaking = false;
    if (utterance) { utterance.onend = utterance.onerror = utterance.onstart = null; utterance = null; synth.cancel(); }
    if (source) { source.onended = null; source.stop(); source.disconnect(); source = null; }
    analyser = null; amount = 0; setMouth(0); status('Ready.');
  }
  $('speakText').onclick = () => {
    stop();
    const text = $('speechText').value.trim();
    const voice = voices.find(v => v.voiceURI === $('voiceSel').value);
    if (!text || !voice || !ready()) { status('Enter text and choose an installed Japanese voice.'); return; }
    utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice; utterance.lang = 'ja-JP'; utterance.rate = +$('speechRate').value;
    utterance.onstart = () => { speaking = true; started = performance.now(); status('Speaking · approximate lip timing'); };
    utterance.onend = () => { speaking = false; setMouth(0); status('Finished.'); utterance = null; };
    utterance.onerror = e => { speaking = false; setMouth(0); status('Speech failed: ' + e.error); utterance = null; };
    status('Starting speech…'); synth.speak(utterance);
  };
  $('stopSpeech').onclick = stop;
  $('speechRate').oninput = () => { $('rateValue').value = $('speechRate').value; };
  $('speechAudio').onchange = () => { stop(); clip = $('speechAudio').files[0] || null; $('playClip').disabled = !clip || !ready(); };
  $('playClip').onclick = async () => {
    stop(); const token = generation;
    if (!clip || !ready()) return;
    try {
      context ||= new AudioContext();
      await context.resume();
      status('Decoding clip…');
      const buffer = await context.decodeAudioData(await clip.arrayBuffer());
      if (token !== generation) return;
      analyser = context.createAnalyser(); analyser.fftSize = 1024;
      samples = new Float32Array(analyser.fftSize);
      source = context.createBufferSource(); source.buffer = buffer;
      source.connect(analyser); analyser.connect(context.destination);
      source.onended = () => { source.disconnect(); source = null; analyser.disconnect(); analyser = null; amount = 0; setMouth(0); status('Finished.'); };
      source.start(); status('Playing · audio-driven lip movement');
    } catch (e) { if (token === generation) { stop(); status('Could not play audio: ' + e.message); } }
  };
  synth?.addEventListener('voiceschanged', refreshVoices);
  refreshVoices();
  addEventListener('pagehide', stop);
  return {
    stop,
    loaded() { refreshVoices(); $('playClip').disabled = !clip; status('Ready. Type Japanese text or choose a voice clip.'); },
    tick(now) {
      let target = 0;
      if (analyser) {
        analyser.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
        target = Math.min(1, Math.max(0, (rms - 0.012) * 9));
      } else if (speaking) {
        const phase = (now * 1000 - started) / 1000 * +$('speechRate').value;
        target = Math.max(0, Math.sin(phase * 21)) * (0.35 + 0.4 * Math.abs(Math.sin(phase * 7)));
      }
      amount += (target - amount) * 0.45;
      if (speaking || analyser || amount > 0.001) setMouth(amount);
    }
  };
}
