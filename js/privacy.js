"use strict";
// Wealth Master — privacy mode (P10)
//
// One switch that takes every amount off the screen, for the train or a shared desk. The
// amounts are not blurred over: the formatters return a fixed mask, so the numbers are not
// in the page at all — not in a tooltip, an axis, a label or a screen reader. The mask is
// the same length whatever the figure, so it does not give away its size.
//
// What stays: names, percentages, dates, arrows and the shape of the charts. A figure that
// was never recorded still shows "—", never a mask: blank is not zero.
//
// Boxes you type into are the one exception. Their value is what gets saved, so it cannot
// be replaced; the stylesheet blurs it until the box is focused.
//
// It is a preference of this device, not part of the data: it is kept under its own key,
// never marks anything unsaved and does not travel with an export.
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.WM = root.WM || {};
    var exported = factory();
    for (var k in exported) root.WM[k] = exported[k];
  }
})(typeof self !== "undefined" ? self : this, function () {

  var KEY = "wealthmaster.privacy";
  var HIDDEN_FIGURE = "••••";
  var on = false;

  function privacyOn() { return on; }

  // Storage can be blocked or full; the switch must still work for this visit.
  function loadPrivacy(storage) {
    try { on = storage.getItem(KEY) === "1"; } catch (e) { on = false; }
    return on;
  }

  function setPrivacy(value, storage) {
    on = !!value;
    try {
      if (on) storage.setItem(KEY, "1");
      else storage.removeItem(KEY);
    } catch (e) { /* remembered for this visit only */ }
    return on;
  }

  return { HIDDEN_FIGURE: HIDDEN_FIGURE, privacyOn: privacyOn, loadPrivacy: loadPrivacy, setPrivacy: setPrivacy };
});
