"use strict";
// Wealth Master — schema v3 data model (FR-7.5, FR-7.8, requirements.md section 6)
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    var exported = factory();
    root.WM = root.WM || {};
    for (var k in exported) root.WM[k] = exported[k];
  }
})(typeof self !== "undefined" ? self : this, function () {

  var SCHEMA_VERSION = 12;

  var ENTITY_LISTS = [
    "institutions", "accounts", "holdings", "valuations",
    "assets", "liabilities", "loanPayments", "loanChecks",
    "scenarios", "goals", "reference", "people"
  ];

  // Whose a record is (FR-13.1). Accounts, physical assets and liabilities carry a
  // `person`: the id of a record in `people`, or JOINT. The first person has a fixed id
  // rather than a random one so that two devices migrating the same file independently
  // arrive at the same record instead of two "Me"s for the merge of ADR 002 to argue over.
  var SELF_ID = "self";
  var JOINT = "joint";

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function getDeviceId() {
    var KEY = "wealthmaster.deviceId";
    try {
      var id = localStorage.getItem(KEY);
      if (!id) {
        id = "dev-" + uid();
        localStorage.setItem(KEY, id);
      }
      return id;
    } catch (e) {
      // localStorage unavailable (e.g. private mode) — per-session fallback only
      return "dev-" + uid();
    }
  }

  // Stamps a record with the fields every mutable record must carry (FR-7.4, FR-7.5).
  // Mutates and returns the record so call sites can chain: stamp(obj, deviceId)
  function stamp(record, deviceId) {
    record.updatedAt = nowIso();
    record.deviceId = deviceId;
    if (record.deleted === undefined) record.deleted = false;
    return record;
  }

  function blank() {
    return {
      schemaVersion: SCHEMA_VERSION,
      institutions: [],
      accounts: [],
      holdings: [],
      valuations: [],
      assets: [],
      liabilities: [],
      loanPayments: [],
      loanChecks: [],
      scenarios: [],
      goals: [],
      reference: [],
      people: [defaultSelf()],
      conflictLog: [],
      settings: { theme: "dark" },
      sync: { status: "offline", lastSyncAt: null, pendingCount: 0 }
    };
  }

  // Factory helpers — id + tombstone fields only; callers set the domain fields.

  // PIDM is modelled at two levels, because they are different facts:
  //   Institution.pidmMember  — is this bank a PIDM member institution at all?
  //   Account.pidmProtected   — is THIS account actually covered?
  // They diverge routinely: a unit trust sold by a PIDM member bank is not
  // protected, while a savings account at the same bank is. FR-9.5 asks for
  // coverage per deposit account; FR-4.4 needs the institution link as well, to
  // aggregate balances across accounts at one bank against the RM250k limit.
  function newInstitution(deviceId) {
    return stamp({ id: uid(), name: "", type: "", pidmMember: false }, deviceId);
  }
  function newAccount(deviceId) {
    return stamp({
      id: uid(), institutionId: null, name: "", class: "cash",
      currency: "MYR", shariah: false, liquid: true, archived: false,
      pidmProtected: false, person: SELF_ID
    }, deviceId);
  }
  // reliefCategory tags a holding whose contributions attract Malaysian income tax
  // relief, so annual totals can be summed for filing (FR-9.4). Null means not eligible,
  // which is the safe default — claiming relief that does not apply is the owner's risk,
  // not something to assume for them.
  //
  // epfAccount names which of EPF's three accounts this holding is, when it is one
  // (FR-9.1): "persaraan", "sejahtera" or "fleksibel". Null for everything else. The
  // three are separate holdings rather than one balance with a derived split, because a
  // statement reports three real figures and deriving them would replace facts with an
  // assumption about a policy that has already changed once.
  function newHolding(deviceId) {
    return stamp({
      id: uid(), accountId: null, name: "", instrumentType: "",
      rate: 0, feePct: 0, salesPct: 0, unitBased: false, fixedPrice: null,
      reliefCategory: null, epfAccount: null
    }, deviceId);
  }
  // A valuation records one subject's position for one period. Exactly one of holdingId,
  // liabilityId or assetId is set. Liabilities and physical assets carry a value over
  // time for the same reason holdings do: a single static figure would apply today's
  // number to every past month, retroactively rewriting history. Amounts default to
  // null — not recorded, which is not the same as zero.
  //
  // fxRate converts this month's balance into MYR: one unit of the account's currency is
  // worth fxRate ringgit. It sits on the valuation rather than the account because a rate
  // is a fact about a month — revaluing 2023 at today's rate would rewrite history.
  // Null means no rate recorded, which is not a rate of 1 (FR-9.6).
  function newValuation(deviceId) {
    return stamp({
      id: uid(), holdingId: null, liabilityId: null, assetId: null, period: "",
      balance: null, units: null, unitPrice: null,
      contribution: null, withdrawal: null, income: null, note: "", fxRate: null
    }, deviceId);
  }
  // No currentValue field: an asset's worth lives in its valuations, like everything
  // else that changes. Keeping a denormalised copy here would let the two drift, and
  // the copy would be the one on screen.
  function newAsset(deviceId) {
    return stamp({
      id: uid(), name: "", class: "property", acquiredOn: null, cost: null,
      depreciationModel: null, linkedLiabilityId: null, liquid: false, person: SELF_ID
    }, deviceId);
  }
  // What a real statement says for one month, so the engine can be checked against it
  // (AC-2, AC-3). This is the owner's own data and stays in their store — the engine is
  // never tuned to a specific loan, only measured against one.
  function newLoanCheck(deviceId) {
    return stamp({
      id: uid(), liabilityId: null, period: "",
      statementInterest: null, statementBalance: null, statementInstalment: null, note: ""
    }, deviceId);
  }

  function newLiability(deviceId) {
    return stamp({
      id: uid(), name: "", type: "", principal: 0, ratePct: 0,
      rateBasis: "reducing", tenureMonths: 0, startDate: null,
      instalment: 0, linkedAssetId: null, person: SELF_ID
    }, deviceId);
  }

  // One member of the household (FR-13). Take-home and spending live here rather than in
  // settings because each person has their own (FR-13.3), and the Rich Life guide needs
  // each one's take-home separately. Null means not recorded, never zero.
  //
  // The first person, as a blank state or a migration creates them, carries no edit stamp:
  // nobody has edited them yet. Stamping them "now" would make every fresh or freshly
  // migrated store look newer than any file imported into it, and the import guard would
  // warn about losing a record nobody wrote.
  function defaultSelf() {
    return {
      id: SELF_ID, name: "Me", monthlyIncome: null, monthlyExpenses: null,
      updatedAt: null, deviceId: null, deleted: false
    };
  }
  function newPerson(deviceId, id, name) {
    return stamp({
      id: id || uid(), name: name || "", monthlyIncome: null, monthlyExpenses: null
    }, deviceId);
  }

  return {
    SCHEMA_VERSION: SCHEMA_VERSION,
    ENTITY_LISTS: ENTITY_LISTS,
    SELF_ID: SELF_ID,
    JOINT: JOINT,
    uid: uid,
    nowIso: nowIso,
    getDeviceId: getDeviceId,
    stamp: stamp,
    blank: blank,
    newInstitution: newInstitution,
    newAccount: newAccount,
    newHolding: newHolding,
    newValuation: newValuation,
    newAsset: newAsset,
    newLiability: newLiability,
    newLoanCheck: newLoanCheck,
    newPerson: newPerson,
    defaultSelf: defaultSelf
  };
});
