document.addEventListener('DOMContentLoaded', () => {
  const lamp = document.querySelector('.wordmark');
  let isOn = true;
  let flickerTimer;

  document.body.addEventListener('click', () => {
    if (isOn) {
      isOn = false;
      clearTimeout(flickerTimer);
      lamp.classList.remove('is-flickering');
      lamp.classList.add('is-off');
    } else {
      isOn = true;
      lamp.classList.remove('is-off');
      lamp.classList.add('is-flickering');
      clearTimeout(flickerTimer);
      flickerTimer = setTimeout(() => {
        lamp.classList.remove('is-flickering');
      }, 700);
    }
  });

  // Mouse speed brightens the bulb: slow moves lift it a little, fast shaking a lot.
  let energy = 0;
  let target = 0;
  let lastX, lastY, lastMove = 0, lastFrame = 0, running = false;

  const frame = (now) => {
    const dt = Math.min((now - lastFrame) / 1000, 0.1);
    lastFrame = now;
    if (now - lastMove > 80) target = 0;
    const rate = target > energy ? 4 : 1.4; // builds quickly, fades slowly
    energy += (target - energy) * (1 - Math.exp(-rate * dt));
    if (energy < 0.002 && target === 0) {
      energy = 0;
      running = false;
    }
    lamp.style.setProperty('--energy', energy.toFixed(3));
    if (running) requestAnimationFrame(frame);
  };

  window.addEventListener('pointermove', (e) => {
    const now = performance.now();
    const dt = now - lastMove;
    if (lastX !== undefined && dt > 0 && dt < 200) {
      const speed = Math.hypot(e.clientX - lastX, e.clientY - lastY) / dt; // px per ms
      const t = Math.min(1, Math.pow(speed / 4, 0.8));
      target = Math.max(t, target * 0.85);
    }
    lastX = e.clientX;
    lastY = e.clientY;
    lastMove = now;
    if (!running) {
      running = true;
      lastFrame = now;
      requestAnimationFrame(frame);
    }
  });
});
