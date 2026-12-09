/* Homepage project selector.
 *
 * Drives the hero mesh viewer between genuine public boards. Every card maps to
 * a model converted from its own public KiCad source; there are no decorative or
 * invented entries. Provenance lives on the markup (data-model) and in
 * scripts/coalesce-devboard-glb.py.
 *
 * Contract:
 *   - NO auto-advance. Nothing moves unless the visitor acts.
 *   - Only the SELECTED model is fetched; the viewer releases the previous
 *     geometry and aborts the previous download on every change.
 *   - Touch swipe works natively (scroll-snap track), and the visible
 *     previous/next buttons plus the dots drive the same state, so keyboard and
 *     switch users get equivalent control with the same transition.
 *   - The track is a scroll container, so it is focusable and arrow keys work.
 *   - prefers-reduced-motion: jumps instantly, no smooth scroll.
 */
(function () {
  "use strict";

  var picker = document.querySelector(".mesh-picker");
  if (!picker) return;

  var track = document.getElementById("mesh-picker-track");
  var cards = Array.prototype.slice.call(track.querySelectorAll(".mesh-card"));
  var dots = Array.prototype.slice.call(picker.querySelectorAll(".mesh-dot"));
  var prev = document.getElementById("mesh-prev");
  var next = document.getElementById("mesh-next");
  var status = document.getElementById("mesh-status");
  var host = document.getElementById("hero-mesh");
  var fallbackImg = host && host.querySelector(".hero-mesh__fallback");
  if (!cards.length || !track) return;

  var index = 0;
  var reduce = window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function nameOf(i) { return cards[i].getAttribute("data-name") || ("Project " + (i + 1)); }

  /* Swap the poster AND the model together, so the static image always matches
     what WebGL is about to draw. Doing only one of the two is how a fallback
     ends up showing a different board from the one selected. */
  function apply(i, opts) {
    var clamp = Math.max(0, Math.min(cards.length - 1, i));
    index = clamp;
    var card = cards[index];
    var model = card.getAttribute("data-model");
    var poster = card.getAttribute("data-poster");

    if (fallbackImg && poster && fallbackImg.getAttribute("src") !== poster) {
      fallbackImg.setAttribute("src", poster);
      fallbackImg.setAttribute("alt",
        "Exterior view of " + nameOf(index) + ", component side up");
    }
    if (host && model) host.setAttribute("data-model", model);
    if (model && typeof window.dshHeroMeshShow === "function") {
      window.dshHeroMeshShow(model);
    }

    dots.forEach(function (d, k) {
      d.setAttribute("aria-selected", k === index ? "true" : "false");
    });
    if (status) status.textContent = "Project " + (index + 1) + " of " + cards.length +
      ": " + nameOf(index);

    // keep the visible card in step with state (swipe and buttons agree).
    // Scroll by DEFAULT: only an explicit { scroll: false } suppresses it. The
    // earlier `if (opts && ...)` made every call without opts a no-op scroll, so
    // the model and status advanced while the visible card stayed behind.
    //
    // Target is measured from live geometry rather than cached offsets: the rect
    // delta plus current scrollLeft is correct regardless of the track's own
    // scroll padding, borders or offsetParent, which offsetLeft arithmetic is not.
    if (!opts || opts.scroll !== false) {
      var trackRect = track.getBoundingClientRect();
      var cardRect = cards[index].getBoundingClientRect();
      var target = track.scrollLeft + (cardRect.left - trackRect.left);
      track.scrollTo({ left: target, behavior: reduce ? "auto" : "smooth" });
    }
  }

  function go(delta) { apply(index + delta); }

  if (prev) prev.addEventListener("click", function () { go(-1); });
  if (next) next.addEventListener("click", function () { go(1); });
  dots.forEach(function (d) {
    d.addEventListener("click", function () {
      apply(parseInt(d.getAttribute("data-index"), 10) || 0);
    });
  });

  // --- keyboard. Arrow keys on the track mirror the buttons; Home/End jump.
  track.addEventListener("keydown", function (e) {
    var k = e.key;
    if (k === "ArrowRight" || k === "ArrowDown") { e.preventDefault(); go(1); }
    else if (k === "ArrowLeft" || k === "ArrowUp") { e.preventDefault(); go(-1); }
    else if (k === "Home") { e.preventDefault(); apply(0); }
    else if (k === "End") { e.preventDefault(); apply(cards.length - 1); }
  });

  // --- touch swipe: the track scroll-snaps natively; on settle, adopt the
  // nearest card as the selected state so the model follows the swipe.
  var settleTimer = null;
  function onScroll() {
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(function () {
      var best = 0, bestDist = Infinity;
      cards.forEach(function (c, i) {
        var d = Math.abs((c.offsetLeft - track.offsetLeft) - track.scrollLeft);
        if (d < bestDist) { bestDist = d; best = i; }
      });
      // do not re-trigger the model swap for the card already showing
      if (best !== index) apply(best, { scroll: false });
    }, 140);
  }
  track.addEventListener("scroll", onScroll, { passive: true });

  apply(0, { scroll: false });
})();