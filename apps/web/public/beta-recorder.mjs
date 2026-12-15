/* global AudioWorkletProcessor, sampleRate, registerProcessor */
// Cada muestra de entrada ocupa 12.000 unidades de tiempo y cada muestra
// de salida ocupa sampleRate. Preservar la fracción entre bloques evita
// perder muestras a 44.100 Hz y permite también dispositivos de 8.000 Hz.
class BetaRecorder extends AudioWorkletProcessor {
  phase = 0
  sum = 0
  frames = new Int16Array(240)
  offset = 0

  process(inputs) {
    const channel = inputs[0][0]
    if (!channel) return true
    for (let i = 0; i < channel.length; i++) {
      let remaining = 12000
      while (remaining > 0) {
        const width = Math.min(remaining, sampleRate - this.phase)
        this.sum += channel[i] * width
        this.phase += width
        remaining -= width
        if (this.phase === sampleRate) {
          const sample = Math.round(32768 * this.sum / sampleRate)
          this.frames[this.offset++] = Math.max(-32768, Math.min(32767, sample))
          this.sum = this.phase = 0
          if (this.offset === this.frames.length) {
            // El puerto copia 20 ms de voz por mensaje. No hay salida de altavoz.
            this.port.postMessage(this.frames)
            this.offset = 0
          }
        }
      }
    }
    return true
  }
}

registerProcessor('beta-recorder', BetaRecorder)
