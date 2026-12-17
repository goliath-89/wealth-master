"use strict";
// Wealth Master — household: whose is whose (FR-13a, docs/requirements-p11.md §4.2)
//
// Accounts, physical assets and liabilities each belong to one person in `people`, or are
// held jointly. Holdings belong to whoever owns their account, and valuations, payments and
// statement checks follow their subject, so ownership is set in three places and inherited
// everywhere else. A holding cannot belong to someone other than its account's owner.
//
// Views partition rather than overlap. A person's view shows what is theirs alone, the
// joint view shows what is shared, and the household view shows everything — so the person
// views and the joint view always add up to the household. Splitting a joint account in
// half into each person's view would put a share on screen that no statement reports, and
// the 50/50 assumption is the owner's to make, not the app's.
//
// scope() narrows a whole state to one view. Every engine then runs on it unchanged, which
// is the point: no calculation learns about people, so none can get them wrong.
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("./schema.js"), require("./entities.js"));
  } else {
    root.WM = root.WM || {};
    var exported = factory(root.WM, root.WM);
    for (var k in exported) root.WM[k] = exported[k];
  }
})(typeof self !== "undefined" ? self : this, function (schema, ent) {

  var SELF_ID = schema.SELF_ID;
  var JOINT = schema.JOINT;
  var HOUSEHOLD = "household";

  // Live people, the first person always first.
  function people(state) {
    var list = ent.live(state && state.people);
    return list.filter(function (p) { return p.id === SELF_ID; })
      .concat(list.filter(function (p) { return p.id !== SELF_ID; }));
  }

  // Two or more people is when ownership is worth asking about. With one, every record is
  // theirs and the controls would only add a question with one answer.
  function isHousehold(state) {
    return people(state).length > 1;
  }

  // A record with no person was written before people existed, by the single owner.
  function ownerOf(rec) {
    return (rec && rec.person) || SELF_ID;
  }

  function personName(state, id) {
    if (id === JOINT) return "Joint";
    var p = ent.byId(state && state.people, id);
    return p ? (p.name || "Unnamed") : "Unknown";
  }

  // The choices for a "whose is this" picker: each person, then joint.
  function ownerChoices(state) {
    return people(state).map(function (p) {
      return { value: p.id, label: p.name || "Unnamed" };
    }).concat([{ value: JOINT, label: "Joint" }]);
  }

  // The views offered on the net worth screen. Joint only appears once something is joint,
  // so a household with nothing shared is not shown an empty view.
  function viewChoices(state) {
    var out = [{ value: HOUSEHOLD, label: "Household" }];
    people(state).forEach(function (p) { out.push({ value: p.id, label: p.name || "Unnamed" }); });
    var anyJoint = ["accounts", "assets", "liabilities"].some(function (list) {
      return ent.live(state[list]).some(function (r) { return ownerOf(r) === JOINT; });
    });
    if (anyJoint) out.push({ value: JOINT, label: "Joint" });
    return out;
  }

  // Live accounts, assets and liabilities that a person owns. A person who still owns
  // something cannot be removed — their records would be left pointing at nobody.
  function ownedBy(state, personId) {
    var out = {};
    ["accounts", "assets", "liabilities"].forEach(function (list) {
      out[list] = ent.live(state[list]).filter(function (r) { return ownerOf(r) === personId; }).length;
    });
    out.total = out.accounts + out.assets + out.liabilities;
    return out;
  }

  // A shallow copy of the state holding only what belongs to one view. Lists that are not
  // owned by anyone (scenarios, goals, settings) are shared by reference, unchanged.
  //
  // The household view returns the state itself, so the default path is byte-for-byte
  // what it was before people existed.
  function scope(state, view) {
    if (!view || view === HOUSEHOLD) return state;
    function mine(r) { return ownerOf(r) === view; }
    var out = {};
    for (var k in state) out[k] = state[k];

    var accounts = (state.accounts || []).filter(mine);
    var acctIds = idSet(accounts);
    var holdings = (state.holdings || []).filter(function (h) { return acctIds[h.accountId]; });
    var assets = (state.assets || []).filter(mine);
    var liabilities = (state.liabilities || []).filter(mine);
    var subjects = merge(idSet(holdings), idSet(assets), idSet(liabilities));
    var liabIds = idSet(liabilities);

    out.accounts = accounts;
    out.holdings = holdings;
    out.assets = assets;
    out.liabilities = liabilities;
    out.valuations = (state.valuations || []).filter(function (v) {
      return subjects[v.holdingId] || subjects[v.assetId] || subjects[v.liabilityId];
    });
    out.loanPayments = (state.loanPayments || []).filter(function (p) { return liabIds[p.liabilityId]; });
    out.loanChecks = (state.loanChecks || []).filter(function (c) { return liabIds[c.liabilityId]; });
    // A person's view carries that person's monthly figures; the joint view carries none,
    // because nobody's take-home is joint.
    out.people = (state.people || []).filter(function (p) { return p.id === view; });
    return out;
  }

  function idSet(list) {
    var o = {};
    list.forEach(function (r) { o[r.id] = true; });
    return o;
  }
  function merge() {
    var o = {};
    for (var i = 0; i < arguments.length; i++) for (var k in arguments[i]) o[k] = true;
    return o;
  }

  // A household monthly figure (take-home or spending): the sum over the people who have
  // recorded one. Null when nobody has — the callers prompt for it rather than divide by
  // zero. `missing` names who has not recorded it, so a household total resting on one
  // person's figure can say so instead of passing for both.
  function monthly(state, field) {
    var total = 0, any = false, missing = [];
    people(state).forEach(function (p) {
      var v = p[field];
      if (v === null || v === undefined || v === "") { missing.push(p.name || "Unnamed"); return; }
      var n = Number(v);
      if (isNaN(n)) { missing.push(p.name || "Unnamed"); return; }
      total += n;
      any = true;
    });
    return { value: any ? Math.round(total * 100) / 100 : null, missing: missing };
  }

  return {
    HOUSEHOLD: HOUSEHOLD,
    people: people,
    isHousehold: isHousehold,
    ownerOf: ownerOf,
    personName: personName,
    ownerChoices: ownerChoices,
    viewChoices: viewChoices,
    ownedBy: ownedBy,
    scopeToPerson: scope,
    monthlyFigure: monthly
  };
});
