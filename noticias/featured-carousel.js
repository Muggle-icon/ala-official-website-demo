(() => {
  const carousel = document.querySelector('#publicaciones');
  const stage = carousel?.querySelector('.press-carousel-stage');
  const controls = carousel?.querySelector('.press-carousel-controls');
  const slides = stage ? Array.from(stage.querySelectorAll('.press-lead')) : [];
  const buttons = controls ? Array.from(controls.querySelectorAll('.press-carousel-number')) : [];
  const feature = carousel?.querySelector('.press-feature');
  const status = carousel?.querySelector('.press-carousel-status');
  if (!stage || !controls || !feature || slides.length !== 3 || buttons.length !== slides.length || !status) return;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const INTERVAL = 7000;
  const CONTROL_INSET = 16;
  const firstNumber = buttons[0].firstElementChild;
  let current = 0;
  let timer;
  let pointerInside = false;
  let focusInside = false;
  const lineLimit = '--press-visible-lines';

  function schedule() {
    window.clearTimeout(timer);
    if (reducedMotion.matches || pointerInside || focusInside || document.hidden) return;
    timer = window.setTimeout(() => {
      show((current + 1) % slides.length, false);
      schedule();
    }, INTERVAL);
  }

  function positionControls() {
    const photo = slides[current].querySelector('.press-photo');
    if (!photo) return;
    const imageBox = photo.getBoundingClientRect();
    const featureBox = feature.getBoundingClientRect();
    if (!imageBox.width || !imageBox.height) return;
    const controlsBox = controls.getBoundingClientRect();
    const numberBox = firstNumber.getBoundingClientRect();
    // Align the visible circles while leaving their larger hit areas intact.
    const leftOffset = numberBox.left - controlsBox.left;
    const bottomOffset = numberBox.bottom - controlsBox.top;
    controls.style.left = `${imageBox.left - featureBox.left + CONTROL_INSET - leftOffset}px`;
    controls.style.top = `${imageBox.bottom - featureBox.top - CONTROL_INSET - bottomOffset}px`;
    controls.classList.add('is-positioned');
  }

  function fitCopy() {
    for (const slide of slides) {
      const copy = slide.querySelector('.press-lead-copy');
      const heading = copy.querySelector('h3');
      const summary = copy.querySelector('.press-summary');
      heading.style.removeProperty(lineLimit);
      summary.style.removeProperty(lineLimit);
      if (!getComputedStyle(copy).getPropertyValue('--press-fit-copy')) continue;

      const top = copy.firstElementChild.getBoundingClientRect().top;
      const bottom = copy.lastElementChild.getBoundingClientRect().bottom;
      const excess = bottom - top - copy.getBoundingClientRect().height;
      if (excess <= .5) continue;

      const titleHeight = heading.getBoundingClientRect().height;
      const summaryHeight = summary.getBoundingClientRect().height;
      const titleLine = parseFloat(getComputedStyle(heading).lineHeight);
      const summaryLine = parseFloat(getComputedStyle(summary).lineHeight);
      const available = titleHeight + summaryHeight - excess;
      // Keep two lines of summary before shortening a long headline.
      const titleLimit = Math.max(2, Math.floor((available - Math.min(summaryHeight, 2 * summaryLine) + .5) / titleLine));
      if (titleLimit * titleLine < titleHeight - .5) heading.style.setProperty(lineLimit, titleLimit);
      const summaryLimit = Math.max(2, Math.floor((available - heading.getBoundingClientRect().height + .5) / summaryLine));
      if (summaryLimit * summaryLine < summaryHeight - .5) summary.style.setProperty(lineLimit, summaryLimit);
    }
    positionControls();
  }

  function show(index, announce) {
    const previous = current;
    current = index;
    slides.forEach((slide, i) => {
      const selected = i === index;
      slide.classList.toggle('is-active', selected);
      slide.classList.toggle('is-outgoing', i === previous && !selected);
      slide.inert = !selected;
      slide.setAttribute('aria-hidden', String(!selected));
      buttons[i].setAttribute('aria-pressed', String(selected));
    });
    if (previous !== index) stage.classList.add('has-cycled');
    positionControls();
    if (announce) {
      const title = slides[index].querySelector('h3')?.textContent.trim() || '';
      status.textContent = `Noticia ${index + 1} de ${slides.length}: ${title}`;
    }
  }

  stage.classList.add('is-ready');
  slides.forEach(slide => { slide.hidden = false; });
  controls.hidden = false;
  show(0, false);
  fitCopy();
  buttons.forEach((button, index) => button.addEventListener('click', () => {
    show(index, true);
    schedule();
  }));
  carousel.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse' || event.pointerType === 'pen') {
      pointerInside = true;
      schedule();
    }
  });
  carousel.addEventListener('pointerleave', event => {
    if (event.pointerType === 'mouse' || event.pointerType === 'pen') {
      pointerInside = false;
      schedule();
    }
  });
  carousel.addEventListener('focusin', event => {
    focusInside = event.target.matches(':focus-visible');
    schedule();
  });
  controls.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    focusInside = true;
    schedule();
  });
  carousel.addEventListener('focusout', event => {
    if (!carousel.contains(event.relatedTarget)) { focusInside = false; schedule(); }
  });
  document.addEventListener('visibilitychange', schedule);
  window.addEventListener('resize', fitCopy);
  if ('ResizeObserver' in window) {
    const observer = new ResizeObserver(fitCopy);
    observer.observe(stage);
    slides.forEach(slide => observer.observe(slide.querySelector('.press-photo')));
  }
  if (document.fonts?.ready) document.fonts.ready.then(fitCopy);
  const onMotionChange = () => { schedule(); };
  if (reducedMotion.addEventListener) reducedMotion.addEventListener('change', onMotionChange);
  else if (reducedMotion.addListener) reducedMotion.addListener(onMotionChange);
  schedule();
})();
