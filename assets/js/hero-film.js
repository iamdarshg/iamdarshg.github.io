/* Code-SDR macro film sheet.
 *
 * A secondary surface, not a replacement for the viewer. The interactive canvas,
 * the two-project selector, drag, touch swipe, dots, prev/next buttons, keyboard
 * and reduced-motion behaviour all stay exactly as they are - this script only
 * owns the dialog.
 *
 * Contract:
 *   - nothing is requested until the visitor opens the sheet (no <source> child,
 *     src attached on open, removed on close so the decoder is released)
 *   - EVERY open yields usable manual playback: the video element has native
 *     controls, so a reduced-motion visitor gets the poster plus a play button
 *     rather than a silent, unstartable element. (An earlier version skipped the
 *     source entirely under reduced motion, which left a 0x0 video with no way to
 *     start it - that is the trap this fixes.)
 *   - normal-motion visitors get autoplay on an intentional open, with the same
 *     native controls available to pause
 *   - close / Escape return focus to the opener and unload the file
 */
(function () {
  "use strict";

  var sheet = document.getElementById("sdr-film");
  var video = document.getElementById("sdr-film-video");
  var openBtn = document.getElementById("sdr-film-open");
  var closeBtn = document.getElementById("sdr-film-close");
  if (!sheet || !video || !openBtn) return;

  var SRC = "/assets/video/Code-SDR-Blender-macro-dense-lane.mp4";
  var reduce = window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function attach() {
    if (video.getAttribute("src") !== SRC) {
      video.setAttribute("src", SRC);
      video.load();
    }
  }

  function unload() {
    try { video.pause(); } catch (e) { /* not playing */ }
    video.removeAttribute("src");
    video.load();          // drops the buffered file and releases the decoder
  }

  openBtn.addEventListener("click", function () {
    if (typeof sheet.showModal === "function") sheet.showModal();
    else sheet.setAttribute("open", "");

    // Always supply a real source so the control is never inert.
    attach();

    if (!reduce) {
      var p = video.play();
      if (p && typeof p.catch === "function") {
        p.catch(function () { /* autoplay blocked: poster + controls remain */ });
      }
    }
    // Reduced motion: no play() call. The poster shows and the visitor decides.
    if (closeBtn) closeBtn.focus();
  });

  function close() {
    unload();
    if (typeof sheet.close === "function") sheet.close();
    else sheet.removeAttribute("open");
    openBtn.focus();       // restore the opener
  }

  if (closeBtn) closeBtn.addEventListener("click", close);

  // Backdrop click dismisses (native dialog reports the sheet itself as target).
  sheet.addEventListener("click", function (e) {
    if (e.target === sheet) close();
  });

  // Esc fires the dialog's own cancel/close; make sure the file is released.
  sheet.addEventListener("close", unload);
  sheet.addEventListener("cancel", unload);
})();