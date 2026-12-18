// Notification audio for renderers without the pose studio's speech controls.
export function createOverlayAudio() {
  let context, source, analyser, samples, done, amount = 0, generation = 0;
  function stop() {
    generation++;
    if (source) {
      source.onended = null;
      source.stop(); source.disconnect(); source = null;
    }
    analyser?.disconnect(); analyser = null;
    amount = 0;
    done?.(); done = null;
  }
  addEventListener('pagehide', () => { stop(); context?.close(); });
  return {
    stop,
    async play(bytes) {
      stop();
      const token = generation;
      context ||= new AudioContext();
      try {
        await context.resume();
        const buffer = await context.decodeAudioData(bytes);
        if (token !== generation) return;
        analyser = context.createAnalyser(); analyser.fftSize = 1024;
        samples = new Float32Array(analyser.fftSize);
        source = context.createBufferSource(); source.buffer = buffer;
        source.connect(analyser); analyser.connect(context.destination);
        const finished = new Promise((resolve) => { done = resolve; });
        source.onended = stop;
        source.start();
        await finished;
      } catch (error) {
        if (token === generation) stop();
        console.warn('Notification audio unavailable:', error);
      }
    },
    mouth(dt) {
      let target = 0;
      if (analyser) {
        analyser.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
        target = Math.min(1, Math.max(0, (rms - 0.012) * 9));
      }
      amount += (target - amount) * (1 - Math.exp(-dt * (target > amount ? 14 : 9)));
      return amount;
    },
    isActive: () => !!source,
  };
}
