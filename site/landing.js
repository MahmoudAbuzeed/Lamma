/* Lamma's landing page: what moves, and the round a visitor can play.
   One rule for the motion: nothing moves unless the visitor scrolls or taps, except Nour. */
(function () {
  'use strict';

  var root = document.documentElement;
  var $ = function (sel, el) { return (el || document).querySelector(sel); };
  var $$ = function (sel, el) { return Array.prototype.slice.call((el || document).querySelectorAll(sel)); };
  var data = JSON.parse($('#landing-data').textContent);
  var rtl = root.dir === 'rtl';
  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var gsap = window.gsap;
  var ScrollTrigger = window.ScrollTrigger;
  var lottie = window.lottie;
  var motion = !reduce && !!gsap && !!ScrollTrigger;

  window.lammaReady = true;
  if (motion) {
    gsap.registerPlugin(ScrollTrigger);
    ScrollTrigger.config({ ignoreMobileResize: true });
  } else {
    root.classList.remove('motion');
  }

  var fill = function (text, vars) {
    return text.replace(/\{(\w+)\}/g, function (_, key) { return vars[key]; });
  };

  function pop(el) {
    if (motion) gsap.fromTo(el, { scale: 0.9 }, { scale: 1, duration: 0.45, ease: 'back.out(2.6)', clearProps: 'transform' });
  }

  function shake(el) {
    if (motion) gsap.fromTo(el, { x: 0 }, { x: 7, duration: 0.07, repeat: 5, yoyo: true, clearProps: 'transform' });
  }

  /** A short burst from `target`, drawn inside `host` (which is positioned). */
  function burst(target, host) {
    if (!motion) return;
    var h = host.getBoundingClientRect();
    var r = target.getBoundingClientRect();
    var cx = r.left - h.left + r.width / 2;
    var cy = r.top - h.top + r.height / 2;
    for (var i = 0; i < 10; i++) {
      var spark = document.createElement('i');
      spark.className = 'spark';
      spark.style.left = cx + 'px';
      spark.style.top = cy + 'px';
      host.appendChild(spark);
      var angle = (i / 10) * Math.PI * 2 + Math.random() * 0.5;
      var reach = 60 + Math.random() * 70;
      gsap.fromTo(
        spark,
        { scale: 0, rotation: 0 },
        {
          x: Math.cos(angle) * reach,
          y: Math.sin(angle) * reach - 20,
          scale: 0.6 + Math.random() * 0.9,
          rotation: 180 * (Math.random() - 0.5),
          duration: 0.7 + Math.random() * 0.3,
          ease: 'power3.out',
        }
      );
      gsap.to(spark, { opacity: 0, duration: 0.3, delay: 0.55, onComplete: spark.remove.bind(spark) });
    }
  }

  /* ---------- The mark: the friends gather ---------- */

  /** Swaps the still mark for its animation; `ready` gets the player once it can draw. */
  function mountMark(el, ready) {
    if (!lottie || !motion) return false;
    var holder = document.createElement('div');
    el.appendChild(holder);
    var anim = lottie.loadAnimation({
      container: holder,
      renderer: 'svg',
      loop: false,
      autoplay: false,
      path: el.getAttribute('data-mark'),
    });
    anim.addEventListener('DOMLoaded', function () {
      $('img', el).style.opacity = 0;
      ready(anim);
    });
    anim.addEventListener('data_failed', function () {
      holder.remove();
      $('img', el).style.opacity = 1;
    });
    return true;
  }

  function setupHero() {
    var hero = $('[data-hero]');
    if (!hero || !motion) return;
    var mark = $('.mark', hero);
    var gathered = 84;
    gsap
      .timeline({ defaults: { ease: 'power3.out' } })
      .fromTo($('.glow', hero), { opacity: 0, scale: 0.55 }, { opacity: 1, scale: 1, duration: 1.6, ease: 'power2.out' }, 0)
      .fromTo($$('h1 .line > span', hero), { y: 0, yPercent: 115 }, { y: 0, yPercent: 0, duration: 0.95, stagger: 0.13, ease: 'power4.out' }, 0.3)
      .fromTo($$('[data-rise]', hero), { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 0.7, stagger: 0.1 }, 0.75);
    var mounted = mountMark(mark, function (anim) {
      anim.play();
      anim.addEventListener('complete', function () {
        // Scrolling away lets the friends leave; scrolling back gathers them again.
        ScrollTrigger.create({
          trigger: hero,
          start: 'top top',
          end: 'bottom 30%',
          scrub: 0.4,
          onUpdate: function (self) {
            anim.goToAndStop(Math.round(gathered - self.progress * (gathered - 14)), true);
          },
        });
      });
    });
    if (!mounted) gsap.fromTo($('img', mark), { opacity: 0, scale: 0.8 }, { opacity: 1, scale: 1, duration: 0.9, ease: 'back.out(1.6)' });
    if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
      gsap.set(mark, { transformPerspective: 900 });
      var tiltX = gsap.quickTo(mark, 'rotationY', { duration: 0.6, ease: 'power3.out' });
      var tiltY = gsap.quickTo(mark, 'rotationX', { duration: 0.6, ease: 'power3.out' });
      hero.addEventListener('pointermove', function (ev) {
        var r = hero.getBoundingClientRect();
        tiltX(((ev.clientX - r.left) / r.width - 0.5) * 16);
        tiltY(((ev.clientY - r.top) / r.height - 0.5) * -12);
      });
      hero.addEventListener('pointerleave', function () {
        tiltX(0);
        tiltY(0);
      });
    }
    gsap.to($('.hero-art', hero), {
      yPercent: 16,
      ease: 'none',
      scrollTrigger: { trigger: hero, start: 'top top', end: 'bottom top', scrub: true },
    });
  }

  function setupOutro() {
    var mark = $('.mark--outro');
    if (!mark) return;
    mountMark(mark, function (anim) {
      ScrollTrigger.create({
        trigger: mark,
        start: 'top 88%',
        onEnter: function () { anim.goToAndPlay(0, true); },
        onLeaveBack: function () { anim.goToAndStop(0, true); },
      });
    });
  }

  /* ---------- Nour ---------- */

  function Cat(el) {
    this.el = el;
    this.anims = {};
    this.mood = null;
    this.visible = true;
  }
  Cat.prototype.show = function (mood) {
    if (!lottie) return;
    var self = this;
    var entry = this.anims[mood];
    this.mood = mood;
    if (entry) {
      if (entry.ready) this.swap();
      return;
    }
    var holder = document.createElement('div');
    holder.style.display = 'none';
    this.el.appendChild(holder);
    entry = this.anims[mood] = {
      holder: holder,
      ready: false,
      anim: lottie.loadAnimation({
        container: holder,
        renderer: 'svg',
        loop: true,
        autoplay: false,
        path: data.cats[mood],
        rendererSettings: { preserveAspectRatio: 'xMidYMax meet' },
      }),
    };
    entry.anim.addEventListener('DOMLoaded', function () {
      entry.ready = true;
      // The mood showing stays up until the one asked for can draw.
      if (self.mood === mood) self.swap();
    });
  };
  Cat.prototype.swap = function () {
    var still = $('img', this.el);
    if (still) still.remove();
    for (var key in this.anims) {
      var other = this.anims[key];
      other.holder.style.display = key === this.mood ? '' : 'none';
      if (key !== this.mood) other.anim.pause();
    }
    var entry = this.anims[this.mood];
    if (reduce) entry.anim.goToAndStop(Math.floor(entry.anim.totalFrames / 2), true);
    else if (this.visible) entry.anim.goToAndPlay(0, true);
    pop(entry.holder);
  };
  Cat.prototype.setVisible = function (visible) {
    this.visible = visible;
    var entry = this.anims[this.mood];
    if (!entry || !entry.ready || reduce) return;
    if (visible) entry.anim.play();
    else entry.anim.pause();
  };

  var cats = (function () {
    var all = [];
    var watch =
      'IntersectionObserver' in window
        ? new IntersectionObserver(
            function (entries) {
              entries.forEach(function (en) {
                var cat = all.filter(function (c) { return c.el === en.target; })[0];
                if (en.isIntersecting && !cat.mood) cat.show('idle');
                cat.setVisible(en.isIntersecting);
              });
            },
            { rootMargin: '240px 0px' }
          )
        : null;
    return function (el) {
      var cat = new Cat(el);
      all.push(cat);
      if (watch) watch.observe(el);
      else cat.show('idle');
      return cat;
    };
  })();

  function setupNour() {
    var sec = $('[data-nour]');
    if (!sec) return;
    var cat = cats($('[data-cat]', sec));
    var line = $('[data-nour-says]', sec);
    var moods = $$('.mood', sec);
    sec.addEventListener('click', function (ev) {
      var button = ev.target.closest('.mood');
      if (!button) return;
      moods.forEach(function (m) { m.setAttribute('aria-pressed', String(m === button)); });
      line.textContent = button.getAttribute('data-line');
      pop(line);
      cat.show(button.getAttribute('data-mood'));
    });
  }

  /* ---------- The round ---------- */

  /** What the app's matcher forgives: case, marks, hamza seats, ta marbuta, final ya. */
  function norm(text) {
    return text
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ًͯ-ٰٟـ]/g, '')
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/[^a-z0-9ء-ي]+/g, '');
  }

  function setupDemo() {
    var box = $('[data-demo]');
    if (!box) return;
    var quiz = $('[data-quiz]', box);
    var cards = $$('.q', quiz);
    var dots = $$('.dots i', quiz);
    var stars = $$('.stars i', quiz);
    var progress = $('[data-progress]', quiz);
    var say = $('[data-say]', box);
    var input = $('input', quiz);
    var cat = cats($('[data-cat]', box));
    var accept = data.accept.map(norm);
    var pointer = matchMedia('(hover: hover) and (pointer: fine)').matches;
    var at = 0;
    var score = 0;
    var busy = false;
    var timer;

    function speak(text, mood) {
      say.textContent = text;
      pop(say);
      cat.show(mood);
    }

    function swap(from, to, done) {
      if (!motion) {
        from.classList.remove('is-on');
        to.classList.add('is-on');
        done();
        return;
      }
      var away = rtl ? 1 : -1;
      gsap
        .timeline({ onComplete: done })
        .to(from, {
          x: 60 * away,
          rotation: 5 * away,
          opacity: 0,
          duration: 0.32,
          ease: 'power2.in',
          onComplete: function () {
            from.classList.remove('is-on');
            gsap.set(from, { clearProps: 'all' });
          },
        })
        .add(function () { to.classList.add('is-on'); })
        .fromTo(to, { y: 26, scale: 0.95, opacity: 0 }, { y: 0, scale: 1, opacity: 1, duration: 0.45, ease: 'back.out(1.7)', clearProps: 'transform,opacity' });
    }

    function go(next) {
      var from = cards[at];
      var to = cards[next];
      var kind = to.getAttribute('data-q');
      at = next;
      dots.forEach(function (dot, i) { dot.classList.toggle('is-now', i === next); });
      progress.textContent = next < data.total ? fill(data.progress, { n: next + 1, total: data.total }) : ' ';
      if (kind === 'typed') cat.show('thinking');
      if (kind === 'end') finish();
      swap(from, to, function () {
        busy = false;
        if (kind === 'typed' && pointer) input.focus({ preventScroll: true });
      });
    }

    function settle(right, line, wait) {
      busy = true;
      dots[at].classList.remove('is-now');
      dots[at].classList.add(right ? 'is-right' : 'is-wrong');
      if (right) score++;
      speak(line, right ? 'celebrate' : 'oops');
      timer = setTimeout(function () { go(at + 1); }, wait);
    }

    function answer(option) {
      var card = cards[at];
      var key = card.getAttribute('data-q') === 'choice' ? 'data-i' : 'data-v';
      var wanted = card.getAttribute('data-answer');
      var right = option.getAttribute(key) === wanted;
      $$('.opt', card).forEach(function (o) {
        o.disabled = true;
        if (o.getAttribute(key) === wanted) o.classList.add('is-right');
      });
      if (right) {
        burst(option, quiz);
        settle(true, key === 'data-v' ? data.right + ' ' + data.boolAfter : data.right, 1500);
      } else {
        option.classList.add('is-wrong');
        shake(option);
        settle(false, fill(data.wrong, { answer: key === 'data-i' ? data.choiceAnswer : data.boolAnswers[wanted] }), 2100);
      }
    }

    function typed(right) {
      input.value = data.shown;
      input.disabled = true;
      if (right) {
        input.parentNode.classList.add('is-right');
        burst(input, quiz);
        settle(true, data.typedRight, 1700);
      } else {
        settle(false, fill(data.wrong, { answer: data.shown }), 2100);
      }
    }

    function finish() {
      var perfect = score === data.total;
      $('[data-score]', quiz).textContent = fill(data.score, { n: score, total: data.total });
      stars.forEach(function (star, i) { star.classList.toggle('is-on', i < score); });
      if (motion) gsap.fromTo(stars, { scale: 0, rotation: -50 }, { scale: 1, rotation: 0, duration: 0.5, stagger: 0.14, delay: 0.4, ease: 'back.out(2.4)' });
      speak(perfect ? data.perfect : data.rematch, perfect ? 'cheer' : 'happy');
    }

    function reset() {
      clearTimeout(timer);
      score = 0;
      $$('.opt', quiz).forEach(function (o) {
        o.disabled = false;
        o.classList.remove('is-right', 'is-wrong');
      });
      input.disabled = false;
      input.value = '';
      input.parentNode.classList.remove('is-right');
      dots.forEach(function (dot) { dot.className = ''; });
      speak(data.hello, 'idle');
      busy = true;
      go(0);
    }

    quiz.addEventListener('click', function (ev) {
      if (ev.target.closest('[data-again]')) return reset();
      if (busy) return;
      var option = ev.target.closest('.opt');
      if (option) answer(option);
      else if (ev.target.closest('[data-skip]')) typed(false);
    });
    // Checked on every keystroke, as in the app: a right answer counts at once and a wrong one is never marked.
    input.addEventListener('input', function () {
      if (!busy && accept.indexOf(norm(input.value)) !== -1) typed(true);
    });
    dots[0].classList.add('is-now');
  }

  /* ---------- Scroll-driven pieces ---------- */

  function setupDoors() {
    var wrap = $('[data-doors]');
    if (!wrap || !motion) return;
    var doors = $$('.door', wrap);
    var mm = gsap.matchMedia();
    // Side by side, each door hangs on its outer edge and swings to face the visitor.
    mm.add('(min-width: 760px)', function () {
      doors.forEach(function (door, i) {
        var onRight = rtl ? i === 0 : i === 1;
        gsap.fromTo(
          door,
          { rotationY: onRight ? -58 : 58, opacity: 0.35, transformOrigin: onRight ? '100% 50%' : '0% 50%' },
          { rotationY: 0, opacity: 1, ease: 'none', scrollTrigger: { trigger: wrap, start: 'top 94%', end: 'top 36%', scrub: 0.5 } }
        );
      });
    });
    mm.add('(max-width: 759px)', function () {
      doors.forEach(function (door, i) {
        var side = (i === 0 ? 1 : -1) * (rtl ? 1 : -1);
        gsap.fromTo(
          door,
          { x: 64 * side, rotation: 4 * side, opacity: 0.3 },
          { x: 0, rotation: 0, opacity: 1, ease: 'none', scrollTrigger: { trigger: door, start: 'top 98%', end: 'top 62%', scrub: 0.5 } }
        );
      });
    });
  }

  function setupParty() {
    var sec = $('[data-party]');
    if (!sec) return;
    var view = $('.steps-view', sec);
    var track = $('.steps', sec);
    var rail = $('.rail i', sec);
    var count = $$('.step', track).length;
    var setRail = function (p) {
      rail.style.setProperty('--p', 100 / count + p * (100 - 100 / count) + '%');
    };
    view.addEventListener(
      'scroll',
      function () {
        var max = view.scrollWidth - view.clientWidth;
        if (max > 0) setRail(Math.min(1, Math.abs(view.scrollLeft) / max));
      },
      { passive: true }
    );
    if (!motion) return;
    gsap.matchMedia().add('(min-width: 900px)', function () {
      var reach = function () { return Math.max(0, track.scrollWidth - view.clientWidth); };
      gsap.to(track, {
        x: function () { return (rtl ? 1 : -1) * reach(); },
        ease: 'none',
        scrollTrigger: {
          trigger: sec,
          start: 'center center',
          end: function () { return '+=' + reach(); },
          pin: true,
          pinSpacing: true,
          scrub: 0.6,
          anticipatePin: 1,
          invalidateOnRefresh: true,
          onUpdate: function (self) { setRail(self.progress); },
        },
      });
      return function () { gsap.set(track, { clearProps: 'transform' }); };
    });
  }

  function setupFan() {
    var sec = $('[data-formats]');
    if (!sec || !motion) return;
    var st = { trigger: $('.fan', sec), start: 'top 90%', end: 'center 55%', scrub: 0.6 };
    gsap.fromTo($('.fan-a', sec), { x: 0, xPercent: 0, rotation: 0, scale: 0.9 }, { x: 0, xPercent: -64, rotation: -9, scale: 1, ease: 'none', scrollTrigger: st });
    gsap.fromTo($('.fan-c', sec), { x: 0, xPercent: 0, rotation: 0, scale: 0.9 }, { x: 0, xPercent: 64, rotation: 9, scale: 1, ease: 'none', scrollTrigger: st });
    gsap.fromTo($('.fan-b', sec), { y: 36, scale: 0.92 }, { y: 0, scale: 1, ease: 'none', scrollTrigger: st });
  }

  function setupTopics() {
    var sec = $('[data-topics]');
    if (!sec || !motion) return;
    var slide = (rtl ? 1 : -1) * 320;
    var st = { trigger: sec, start: 'top bottom', end: 'bottom top', scrub: 0.8 };
    gsap.fromTo($('.row--a', sec), { x: 0 }, { x: slide, ease: 'none', scrollTrigger: st });
    gsap.fromTo($('.row--b', sec), { x: slide }, { x: 0, ease: 'none', scrollTrigger: st });
  }

  /* ---------- Two looks ---------- */

  function setupLooks() {
    var sec = $('[data-looks]');
    if (!sec) return;
    var buttons = $$('[data-look]', sec);
    var theme = $('meta[name="theme-color"]');

    function apply(look) {
      if (look === 'blossom') root.setAttribute('data-look', look);
      else root.removeAttribute('data-look');
      buttons.forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-look') === look)); });
      theme.content = getComputedStyle(root).getPropertyValue('--night-bottom').trim();
    }

    sec.addEventListener('click', function (ev) {
      var button = ev.target.closest('[data-look]');
      if (!button || button.getAttribute('aria-pressed') === 'true') return;
      var look = button.getAttribute('data-look');
      if (reduce || !document.startViewTransition) return apply(look);
      // The new look spreads from the switch across the page.
      var r = button.getBoundingClientRect();
      var x = r.left + r.width / 2;
      var y = r.top + r.height / 2;
      var radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
      document
        .startViewTransition(function () { apply(look); })
        .ready.then(function () {
          root.animate(
            { clipPath: ['circle(0px at ' + x + 'px ' + y + 'px)', 'circle(' + radius + 'px at ' + x + 'px ' + y + 'px)'] },
            { duration: 700, easing: 'cubic-bezier(.3, .7, .2, 1)', pseudoElement: '::view-transition-new(root)' }
          );
          burst(button, sec);
        });
    });
  }

  /* ---------- A store that is not open yet ---------- */

  function setupStores() {
    var toast = $('.toast');
    var timer;
    document.addEventListener('click', function (ev) {
      var link = ev.target.closest('[data-soon]');
      if (!link) return;
      ev.preventDefault();
      toast.textContent = fill(data.soonToast, { store: link.getAttribute('data-soon') });
      toast.hidden = false;
      clearTimeout(timer);
      timer = setTimeout(function () { toast.hidden = true; }, 3800);
    });
  }

  /* ---------- The way to the stores, while neither pane that holds them is on screen ---------- */

  function setupFloat() {
    var link = $('[data-float]');
    if (!link || !('IntersectionObserver' in window)) return;
    var seen = { hero: true, outro: false };
    var watch = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        seen[en.target.hasAttribute('data-hero') ? 'hero' : 'outro'] = en.isIntersecting;
      });
      link.hidden = seen.hero || seen.outro;
    });
    watch.observe($('[data-hero]'));
    watch.observe($('[data-outro]'));
  }

  setupHero();
  setupDemo();
  setupDoors();
  setupParty();
  setupFan();
  setupTopics();
  setupNour();
  setupLooks();
  setupOutro();
  setupStores();
  setupFloat();

  if (motion) {
    // Text reflows once the fonts arrive, which moves every scroll position below it.
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { ScrollTrigger.refresh(); });
    window.addEventListener('load', function () { ScrollTrigger.refresh(); });
  }
})();
