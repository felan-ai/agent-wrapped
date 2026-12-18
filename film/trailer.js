// The film: a 15 second trailer on a fixed shot grid at 120 BPM. The grid, the motion and
// the sounds live here. The words and the picked numbers arrive as one object, built by
// scripts/lib/screenplay.mjs. HyperFrames renders by seeking a paused timeline, so nothing
// here uses timers or unseeded randomness.
(function () {
  const GRID = { hook: 0, cast: 2, montage: 5, hush: 6.5, title: 8, quotes: 10, end: 13, total: 15 };
  const FRAME = 1 / 30;
  const WIDTH = 952;

  // One entry per genre in scripts/lib/catalog.mjs, under the same id.
  // em is the average glyph width of the display face in ems, and w holds the widths of
  // capitals, digits, punctuation, slim letters and wide letters relative to it. They fit
  // a line to the frame. The numbers were measured from HyperFrames snapshots, with a margin.
  // bed is the music volume, set so each kit's mix peaks just under full scale.
  const KITS = {
    heist: {
      bed: 0.5, crew: "The crew", reviews: "The debrief", upper: true, em: 0.372, w: [1, 0.98, 0.47, 0.55, 1.41], cut: "whip", title: "slam", ease: "expo.out", drift: [1, 1.07], shake: 1,
      hush: { em: 0.61, max: 76 }, quoteMax: 150,
      scheme: { hook: "s-ac", cast: "s-agent", flash: ["s-ink", "s-ac2", "s-paper"], hush: "s-ink", title: "s-ink", quote: "s-paper", end: "s-ink" },
      sfx: { hit: "hit", cut: "whoosh", tick: "tick", type: "type", star: "pop", end: "chime" },
    },
    thriller: {
      bed: 0.66, crew: "The witnesses", reviews: "Witness statements", upper: true, em: 0.585, w: [1, 0.98, 0.52, 0.6, 1.61], cut: "glitch", title: "flicker", ease: "power2.out", drift: [1, 1.12], shake: 1,
      hush: { em: 0.61, max: 76 }, quoteMax: 104, titleWidth: 880,
      scheme: { hook: "s-ink", cast: "s-ink", flash: ["s-ink", "s-ac", "s-ink"], hush: "s-ink", title: "s-ink", quote: "s-ink", end: "s-ink" },
      sfx: { hit: "hit", cut: "tick", tick: "tick", type: "type", star: "tick", end: "chime" },
    },
    romcom: {
      bed: 0.6, crew: "The love interests", reviews: "What they said", em: 0.57, w: [1.37, 1.04, 0.59, 0.65, 1.68], cut: "pop", title: "swoon", ease: "back.out(1.7)", drift: [1.03, 1], shake: 0.4,
      hush: { max: 86 }, quoteMax: 124,
      scheme: { hook: "s-paper", cast: "s-paper", flash: ["s-ac", "s-paper", "s-ac2"], hush: "s-ink", title: "s-ac", quote: "s-paper", end: "s-ink" },
      sfx: { hit: "pop", cut: "whoosh", tick: "pop", type: "type", star: "pop", end: "chime" },
    },
    documentary: {
      bed: 0.66, crew: "The species", reviews: "Field notes", em: 0.52, w: [1.46, 1.16, 0.54, 0.72, 1.91], cut: "dissolve", title: "rise", ease: "power2.out", drift: [1, 1.09], shake: 0,
      hush: { max: 88 }, quoteMax: 110,
      scheme: { hook: "s-ink", cast: "s-paper", flash: ["s-ac2", "s-paper", "s-ac"], hush: "s-ink", title: "s-ink", quote: "s-paper", end: "s-ink" },
      sfx: { hit: null, cut: null, tick: "pop", type: "type", star: "pop", end: "chime" },
    },
    scifi: {
      bed: 0.56, crew: "The fleet", reviews: "Ship's log", upper: true, em: 0.83, w: [1, 0.88, 0.45, 0.5, 1.4], cut: "warp", title: "converge", ease: "expo.out", drift: [1.05, 1], shake: 0.6,
      hush: { em: 0.61, max: 72 }, quoteMax: 84,
      scheme: { hook: "s-ink", cast: "s-ink", flash: ["s-ac", "s-ink", "s-ac2"], hush: "s-ink", title: "s-ink", quote: "s-ink", end: "s-ink" },
      sfx: { hit: "hit", cut: "zap", tick: "tick", type: "type", star: "tick", end: "chime" },
    },
    sports: {
      bed: 0.5, crew: "The roster", reviews: "Post-game interviews", upper: true, em: 0.83, w: [1, 0.89, 0.44, 0.52, 1.23], cut: "push", title: "slam", ease: "expo.out", drift: [1, 1.05], shake: 1,
      hush: { em: 0.56, w: [1.25, 1.1, 0.5, 0.5, 1.55], max: 74 }, quoteMax: 92,
      scheme: { hook: "s-ac2", cast: "s-ink", flash: ["s-ac", "s-paper", "s-ac2"], hush: "s-ink", title: "s-ac", quote: "s-paper", end: "s-ink" },
      sfx: { hit: "hit", cut: "whoosh", tick: "tick", type: "type", star: "pop", end: "whistle" },
    },
  };

  // at: seconds into the file where the sound lands. Files come from tools/make_audio.py.
  const SFX = {
    hit: { at: 0, len: 1.4, vol: 0.2 },
    whoosh: { at: 0.15, len: 0.4, vol: 0.45 },
    tick: { at: 0, len: 0.06, vol: 0.5 },
    pop: { at: 0, len: 0.16, vol: 0.5 },
    type: { at: 0, len: 0.5, vol: 0.6 },
    chime: { at: 0, len: 1.4, vol: 0.32 },
    zap: { at: 0, len: 0.22, vol: 0.35 },
    whistle: { at: 0, len: 0.5, vol: 0.22 },
  };

  const STAR = '<svg viewBox="0 0 24 24"><path d="M12 1.8l3 6.9 7.5.7-5.7 5 1.7 7.3L12 17.8l-6.5 3.9 1.7-7.3-5.7-5 7.5-.7z"/></svg>';
  const h = (tag, cls, html) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  };
  // Every string in the film object was written by an agent or read from disk, so it is text, never markup.
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  // The width of a line in units of the kit's average glyph.
  function units(text, K) {
    const [cap, digit, punct, slim, wide] = K.w;
    const s = K.upper ? String(text).toUpperCase() : String(text);
    return [...s].reduce((n, c) => n + (c >= "0" && c <= "9" ? digit : " .,:;'!|·-".includes(c) ? punct : (K.upper ? "I" : "iIlj").includes(c) ? slim : "MWmw@%".includes(c) ? wide : c !== c.toLowerCase() ? cap : 1), 0);
  }
  const stars = (n) => `<div class="qu-stars">${[1, 2, 3, 4, 5].map((i) => (i <= n ? `<span>${STAR}</span>` : `<span class="off">${STAR}</span>`)).join("")}</div>`;

  function buildTrailer(root, film) {
    const K = KITS[film.kit];
    if (!K) throw new Error("Unknown kit: " + film.kit);
    const tl = gsap.timeline({ paused: true });
    const cues = [];
    const fit = (text, max, width) => Math.floor(Math.min(max, (width || WIDTH) / (Math.max(units(text, K), 1.5) * K.em)));
    const cue = (t, name, gain) => name && cues.push([t, name, gain == null ? 1 : gain]);
    const byline = [film.handle, film.covers].filter(Boolean).map(esc).join(" &middot; ");

    root.className = "tr kit-" + film.kit;
    root.innerHTML = "";
    const stage = h("div", "tr-stage");
    const flash = h("div", "tr-flash");
    const grain = h("div", "tr-grain");
    root.append(stage, h("div", "tr-vig"), grain, flash,
      h("div", "tr-bar top", `<span><b>AGENT WRAPPED</b> ${esc(film.year)}</span><span>${esc(film.repo)}</span>`),
      h("div", "tr-bar bot", `<span>${byline}</span>`));
    tl.fromTo(grain, { x: 0, y: 0 }, { x: 240, y: 160, duration: GRID.total, ease: `steps(${Math.round(GRID.total * 12)})` }, 0);

    // A dissolve needs the outgoing shot to stay up while the next one fades in over it.
    const tail = K.cut === "dissolve" ? 0.3 : 0;
    function shot(cls, scheme, start, dur, html, color) {
      const el = h("div", `tr-shot sh-${cls} ${scheme}`, `<div class="art"></div><div class="cam">${html}</div>`);
      if (color) el.style.setProperty("--agent", color);
      stage.appendChild(el);
      tl.set(el, { autoAlpha: 1 }, start);
      if (start + dur < GRID.total) tl.set(el, { autoAlpha: 0 }, Math.min(start + dur + tail, GRID.total));
      tl.fromTo(el.querySelector(".cam"), { scale: K.drift[0] }, { scale: K.drift[1], duration: dur, ease: "none" }, start);
      tl.fromTo(el.querySelector(".art"), { x: 0, y: 0 }, { x: -46, y: -28, duration: dur, ease: "none" }, start);
      return el;
    }

    // A white frame and five frames of shake, timed to a bass hit. Frame 1 of the video
    // is the thumbnail in most feeds, so the opening hit shakes without the white frame.
    function impact(t, k) {
      k *= K.shake;
      if (!k) return;
      if (t > 0) tl.fromTo(flash, { opacity: 0.8 * k }, { opacity: 0, duration: 0.24, ease: "power2.out", immediateRender: false }, t);
      [[-1, 0.6], [0.8, -0.9], [-0.6, 0.5], [0.4, -0.3], [0, 0]].forEach(([x, y], i) => tl.set(stage, { x: x * 16 * k, y: y * 16 * k }, t + (i + 1) * FRAME));
    }

    // How one shot hands over to the next. Each kit has one move.
    function cutTo(prev, next, t) {
      cue(t, K.sfx.cut, 0.8);
      if (K.cut === "whip") {
        tl.to(prev, { xPercent: -106, skewX: -10, duration: 0.16, ease: "power3.in" }, t - 0.16);
        tl.fromTo(next, { xPercent: 106, skewX: -10 }, { xPercent: 0, skewX: 0, duration: 0.36, ease: "expo.out" }, t);
      } else if (K.cut === "push") {
        tl.to(prev, { yPercent: -104, duration: 0.16, ease: "power3.in" }, t - 0.16);
        tl.fromTo(next, { yPercent: 104 }, { yPercent: 0, duration: 0.34, ease: "expo.out" }, t);
      } else if (K.cut === "glitch") {
        tl.fromTo(next, { x: 54, skewX: 7 }, { x: 0, skewX: 0, duration: 0.1, ease: "steps(3)" }, t);
        tl.fromTo(flash, { opacity: 0.16 }, { opacity: 0, duration: 0.1, immediateRender: false }, t);
      } else if (K.cut === "warp") {
        tl.to(prev, { scale: 0.82, opacity: 0, duration: 0.14, ease: "power2.in" }, t - 0.14);
        tl.fromTo(next, { scale: 1.4, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.3, ease: "expo.out" }, t);
        tl.fromTo(flash, { opacity: 0.14 }, { opacity: 0, duration: 0.16, immediateRender: false }, t);
      } else if (K.cut === "dissolve") {
        tl.fromTo(next, { opacity: 0 }, { opacity: 1, duration: 0.3, ease: "power1.inOut" }, t);
      } else {
        tl.to(prev, { opacity: 0, duration: 0.12 }, t - 0.12);
        tl.fromTo(next, { scale: 0.9, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.32, ease: "back.out(1.8)" }, t);
      }
    }

    // Hook: the number is readable on frame 1, then three fragments land on the beat.
    const wordSize = Math.min(...film.hook.words.map((w) => fit(w, 124)));
    const hook = shot("hook", K.scheme.hook, GRID.hook, GRID.cast,
      `<div class="hk-big d" style="--fs:${fit(film.hook.big, 520, 900)}px">${esc(film.hook.big)}</div><div class="hk-unit">${esc(film.hook.unit)}</div>
       <div class="hk-words">${film.hook.words.map((w) => `<div class="d" style="--fs:${wordSize}px">${esc(w)}</div>`).join("")}</div>`);
    impact(0, 1);
    cue(0, K.sfx.hit, 1);
    tl.fromTo(hook.querySelector(".hk-big"), { scale: 1.08, transformOrigin: "0 50%" }, { scale: 1, duration: 0.45, ease: "expo.out", transformOrigin: "0 50%" }, 0);
    tl.fromTo(hook.querySelector(".hk-unit"), { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.25 }, 0.15);
    [...hook.querySelectorAll(".hk-words div")].forEach((w, i) => {
      const t = 0.5 * (i + 1);
      tl.fromTo(w, { opacity: 0, x: -70 }, { opacity: 1, x: 0, duration: 0.24, ease: K.ease }, t);
      tl.fromTo(hook, { scale: 1.04 }, { scale: 1, duration: 0.22, ease: "power2.out", immediateRender: false }, t);
      cue(t, K.sfx.tick, 0.9);
    });

    // Cast: one card per agent. The role is written by the agent, the stat is measured.
    const each = (GRID.montage - GRID.cast) / film.cast.length;
    let prev = hook;
    film.cast.forEach((c, i) => {
      const t = GRID.cast + i * each;
      const el = shot("cast", K.scheme.cast, t, each,
        `<div class="kick"><span>${K.crew}</span><span>${i + 1} / ${film.cast.length}</span></div>
         <div class="ca-name d" style="--fs:${fit(c.name, 400)}px">${esc(c.name)}</div>
         <div class="ca-role d" style="--fs:${fit(c.role, 128, 880)}px">${esc(c.role)}</div>
         <div class="ca-stat">${esc(c.stat)}</div>`, c.color);
      el.querySelector(".art").dataset.n = i + 1;
      cutTo(prev, el, t);
      tl.fromTo(el.querySelector(".ca-role"), { opacity: 0, scale: 1.5, transformOrigin: "0 50%" }, { opacity: 1, scale: 1, duration: 0.2, ease: "expo.out", transformOrigin: "0 50%" }, t + 0.22);
      tl.fromTo(el.querySelector(".ca-stat"), { opacity: 0, y: 20 }, { opacity: 1, y: 0, duration: 0.2 }, t + 0.4);
      cue(t + 0.22, K.sfx.star, 0.5);
      prev = el;
    });

    // Montage: a hard cut on every beat. The last number is swallowed by a closing iris.
    film.montage.forEach((m, i) => {
      const t = GRID.montage + i * 0.5;
      const last = i === film.montage.length - 1;
      const el = shot("flash", K.scheme.flash[i % K.scheme.flash.length], t, 0.5,
        `<div class="mo-big d" style="--fs:${fit(m.big, 480)}px">${esc(m.big)}</div><div class="mo-lab">${esc(m.label)}</div>${last ? '<div class="mo-iris"></div>' : ""}`);
      tl.set(el.querySelector(".cam"), { rotation: K.shake ? (i % 2 ? 2.5 : -2.5) : 0 }, t);
      tl.fromTo(el.querySelector(".mo-big"), { scale: 1.4 }, { scale: 1, duration: 0.24, ease: "expo.out" }, t);
      cue(t, K.sfx.tick, 1);
      if (last) {
        tl.to(el.querySelector(".mo-big"), { scale: 2.6, duration: 0.24, ease: "power3.in" }, t + 0.26);
        tl.fromTo(el.querySelector(".mo-iris"), { scale: 0 }, { scale: 1, duration: 0.24, ease: "power2.in" }, t + 0.26);
      }
    });

    // Hush: the music drops out and two short lines type themselves.
    // The hush is set in the kit's text face. hush.em alone means a monospaced face, hush.em
    // with hush.w a proportional one, and neither means the display face.
    const hushWidth = (l) => (K.hush.w ? units(l, K.hush) : Math.max(l.length, 8)) * K.hush.em;
    const hushSize = K.hush.em
      ? Math.floor(Math.min(K.hush.max, WIDTH / Math.max(...film.hush.map(hushWidth))))
      : Math.min(...film.hush.map((l) => fit(l, K.hush.max)));
    const hush = shot("hush", K.scheme.hush, GRID.hush, GRID.title - GRID.hush,
      film.hush.map((l) => `<div class="hu-line" style="font-size:${hushSize}px">${[...l].map((c) => `<span>${esc(c)}</span>`).join("")}</div>`).join(""));
    [...hush.querySelectorAll(".hu-line")].forEach((line, i) => {
      const t = GRID.hush + 0.1 + i * 0.65;
      const chars = [...line.children];
      chars.forEach((c, n) => tl.set(c, { opacity: 1 }, t + (n * 0.42) / chars.length));
      cue(t, K.sfx.type, 1);
    });

    // Title: the film's name, written by the agent, lands on the loudest hit.
    // The agent may mark its preferred line break with "|".
    const name = film.title.replace(/\|/g, " ");
    const lines = film.title.includes("|") ? film.title.split("|") : name.length > 9 && name.includes(" ") ? splitTitle(name) : [name];
    const titleSize = Math.min(620 / lines.length, ...lines.map((l) => fit(l, 430, K.titleWidth)));
    const title = shot("title", K.scheme.title, GRID.title, GRID.quotes - GRID.title,
      `<div class="ti-pre">${film.handle ? esc(film.handle) + " presents" : "Their agents present"}</div>
       <div class="ti-title d">${lines.map((l) => `<span class="ln" style="--fs:${titleSize}px">${[...l].map((c) => `<span class="ch">${esc(c)}</span>`).join("")}</span>`).join("")}</div>
       <div class="ti-rule"></div><div class="ti-tag">${esc(film.tagline)}</div>`);
    cue(GRID.title, K.sfx.hit, 1.15);
    impact(GRID.title, 1);
    const chars = [...title.querySelectorAll(".ch")];
    const titleLines = [...title.querySelectorAll(".ln")];
    if (K.title === "flicker") {
      chars.forEach((c, n) => tl.fromTo(c, { opacity: 0 }, { opacity: 1, duration: 0.08 }, GRID.title + 0.06 + ((n * 7) % chars.length) * (0.6 / chars.length)));
    } else if (K.title === "converge") {
      titleLines.forEach((ln) => {
        const cs = [...ln.children];
        cs.forEach((c, n) => tl.fromTo(c, { opacity: 0, x: (n - (cs.length - 1) / 2) * 46 }, { opacity: 1, x: 0, duration: 0.5, ease: "expo.out" }, GRID.title));
      });
    } else if (K.title === "rise") {
      titleLines.forEach((ln, n) => tl.fromTo(ln, { opacity: 0, y: 46 }, { opacity: 1, y: 0, duration: 0.6, ease: "power2.out" }, GRID.title + n * 0.2));
    } else {
      const swoon = K.title === "swoon";
      const origin = swoon ? "50% 50%" : "0 50%";
      titleLines.forEach((ln, n) => {
        tl.fromTo(ln, { opacity: 0, scale: swoon ? 0.6 : 2.1, rotation: swoon ? -5 : 0, transformOrigin: origin }, { opacity: 1, scale: 1, rotation: 0, duration: 0.3, ease: K.ease, transformOrigin: origin }, GRID.title + n * 0.25);
        if (n) { impact(GRID.title + 0.25, 0.5); cue(GRID.title + 0.25, K.sfx.tick, 1); }
      });
    }
    tl.fromTo(title.querySelector(".ti-rule"), { scaleX: 0 }, { scaleX: 1, duration: 0.35, ease: "power2.out" }, GRID.title + 0.55);
    tl.fromTo(title.querySelector(".ti-tag"), { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.3 }, GRID.title + 0.6);

    // Reviews: what each agent says about its human. Stars are computed, the line is written.
    const span = (GRID.end - GRID.quotes) / film.quotes.length;
    prev = title;
    film.quotes.forEach((q, i) => {
      const t = GRID.quotes + i * span;
      const size = Math.round(Math.min(K.quoteMax, Math.sqrt((WIDTH * 540) / (units(q.text, K) * K.em * 0.95))));
      const el = shot("quote", K.scheme.quote, t, span,
        `<div class="kick"><span>${K.reviews}</span><span>${i + 1} / ${film.quotes.length}</span></div>
         ${stars(q.stars)}<div class="qu-text d" style="--fs:${size}px">&ldquo;${esc(q.text)}&rdquo;</div>
         <div class="qu-by"><i></i>${esc(q.name)}</div>`, q.color);
      cutTo(prev, el, t);
      [...el.querySelectorAll(".qu-stars span:not(.off)")].forEach((st, n) => tl.fromTo(st, { scale: 0 }, { scale: 1, duration: 0.2, ease: "back.out(2.5)" }, t + 0.12 + n * 0.05));
      tl.fromTo(el.querySelector(".qu-text"), { opacity: 0, y: 40 }, { opacity: 1, y: 0, duration: 0.26, ease: "power3.out" }, t + 0.08);
      tl.fromTo(el.querySelector(".qu-by"), { opacity: 0 }, { opacity: 1, duration: 0.2 }, t + 0.4);
      cue(t + 0.12, K.sfx.star, 0.7);
      prev = el;
    });

    // End card: the still that gets screenshotted, and the one line that makes the next video.
    const avg = film.quotes.reduce((n, q) => n + q.stars, 0) / film.quotes.length;
    const end = shot("end", K.scheme.end, GRID.end, GRID.total - GRID.end,
      `<div class="en-top"><div class="en-score d">0.0</div><div>${stars(Math.round(avg))}<p>Rated by<br>${film.handle && film.handle.length <= 14 ? esc(film.handle) + "&rsquo;s" : "their"} own agents</p></div></div>
       <div><div class="en-title d" style="--fs:${fit(name, 170)}px">${esc(name)}</div><div class="en-sub">${esc(film.kitLabel)} &middot; ${esc(film.covers)}</div></div>
       <div class="en-grid">${film.card.map((c) => `<div><b class="d">${esc(c.big)}</b><span>${esc(c.label)}</span></div>`).join("")}</div>
       <div class="en-cta"><div class="k">What genre was your year? Tell your agent:</div><div class="c">make my agent wrapped<br><em>${esc(film.repo)}</em></div></div>`);
    cutTo(prev, end, GRID.end);
    cue(GRID.end, K.sfx.hit, 0.7);
    impact(GRID.end, 0.5);
    const score = end.querySelector(".en-score");
    const count = { v: 0 };
    tl.to(count, { v: avg, duration: 0.45, ease: "power2.out", onUpdate: () => { score.textContent = count.v.toFixed(1); } }, GRID.end + 0.05);
    tl.fromTo(end.querySelectorAll(".en-grid div"), { opacity: 0, y: 26 }, { opacity: 1, y: 0, duration: 0.22, stagger: 0.05 }, GRID.end + 0.2);
    tl.fromTo(end.querySelector(".en-cta"), { opacity: 0, y: 40 }, { opacity: 1, y: 0, duration: 0.3, ease: "power3.out" }, GRID.end + 0.5);
    cue(GRID.end + 0.5, K.sfx.end, 1);
    tl.set({}, {}, GRID.total);

    // Sound: one synthesized bed per kit, plus one clip per cue. The composition file
    // mounts these as <audio> elements, because HyperFrames only looks for media made
    // by a script when the page's own inline script creates it.
    const clips = [{ id: "bed", src: `audio/bed-${film.kit}.mp3`, start: 0, from: 0, len: GRID.total, vol: K.bed }];
    cues.forEach(([t, name, gain], i) => {
      const f = SFX[name];
      const start = Math.max(0, t - f.at);
      clips.push({ id: "sfx" + i, src: `audio/sfx-${name}.mp3`, start, from: start - (t - f.at), len: Math.min(f.len, GRID.total - start), vol: f.vol * gain });
    });

    return { tl, duration: GRID.total, clips };
  }

  // Breaks a title into two lines of similar length at a space.
  function splitTitle(t) {
    const words = t.split(" ");
    let best = 1;
    for (let i = 1; i < words.length; i++) {
      const a = words.slice(0, i).join(" ").length, b = words.slice(0, best).join(" ").length;
      if (Math.abs(a - t.length / 2) < Math.abs(b - t.length / 2)) best = i;
    }
    return [words.slice(0, best).join(" "), words.slice(best).join(" ")];
  }

  window.AWT = { buildTrailer, GRID, KITS, SFX };
})();
