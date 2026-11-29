/**
 * JumpIn transactions. Call with a db that has runTransaction(fn).
 * fn receives { get, set, del } and must be retried by the db on conflict.
 */
const core = require("./core.js");
const crypto = require("crypto");

/* c8 ignore next 6 */
let localSecrets = {};
try { localSecrets = require(require("fs").existsSync(__dirname + "/../secrets.json") ? "../secrets.json" : "../functions/secrets.json"); } catch (e) { localSecrets = {}; }
const GENERIC_LINK = "This link no longer works. Request a new text from the ride page.";
const SUPERADMIN_EMAIL = String(process.env.JUMPIN_SUPERADMIN_EMAIL || localSecrets.superadmin_email || "").trim().toLowerCase();
const PLATFORM_ADMIN_PHONE = "+19802531359";
const PLATFORM_SUPPORT_NOTE = String(process.env.JUMPIN_SUPPORT_NOTE || localSecrets.jumpin_support_note || "").trim();

function clone(value) {
  return value == null ? null : JSON.parse(JSON.stringify(value));
}

function arr(value) {
  return Array.isArray(value) ? value : [];
}

function createMemoryDb(seed) {
  const docs = {};
  const versions = {};
  Object.keys(seed || {}).forEach(function (key) {
    docs[key] = clone(seed[key]);
    versions[key] = 1;
  });
  let chain = Promise.resolve();
  let pendingHook = null;
  function runTransaction(fn) {
    const exec = function () {
      return attempt(0);
    };
    function attempt(n) {
      const base = {};
      Object.keys(docs).forEach(function (key) { base[key] = versions[key] || 0; });
      const writes = {};
      const tx = {
        get: function (key) {
          if (Object.prototype.hasOwnProperty.call(writes, key)) return clone(writes[key]);
          return clone(docs[key] == null ? null : docs[key]);
        },
        set: function (key, value) { writes[key] = clone(value); },
        del: function (key) { writes[key] = null; }
      };
      return Promise.resolve(fn(tx)).then(function (result) {
        if (pendingHook) {
          const hook = pendingHook;
          pendingHook = null;
          hook(versions);
        }
        const keys = Object.keys(base);
        for (let i = 0; i < keys.length; i++) {
          if ((versions[keys[i]] || 0) !== base[keys[i]]) {
            if (n >= 7) throw new Error("transaction contention");
            return attempt(n + 1);
          }
        }
        Object.keys(writes).forEach(function (key) {
          if (writes[key] == null) delete docs[key];
          else docs[key] = writes[key];
          versions[key] = (versions[key] || 0) + 1;
        });
        return result;
      });
    }
    const run = chain.then(exec, exec);
    chain = run.then(function () {}, function () {});
    return run;
  }
  return {
    runTransaction: runTransaction,
    snapshot: function () { return clone(docs); },
    interfere: function (hook) { pendingHook = hook; }
  };
}

function gidOf(input) {
  const g = core.normalizeGroupId(input && input.groupId);
  return g || "default";
}

function pathsFor(gid) {
  const g = gid || "default";
  if (g === "default") {
    return {
      groupId: "default",
      config: "settings/carpool_config",
      groupMeta: "carpool_groups/default",
      broadcastIndex: "carpool_private/broadcast_index",
      memberIndex: "carpool_private/member_index",
      blockIndex: "carpool_private/block_index",
      limitIndex: "carpool_private/limit_index",
      audience: function (id) { return "carpool_private/audience/" + id; },
      phone: function (e164) { return "carpool_private/phones/" + core.phoneHash16(e164); },
      block: function (hash) { return "carpool_private/blocks/" + hash; },
      ridePrivate: function (id) { return "carpool_private/rides/" + id; },
      ridePublic: function (id) { return "carpool_public/rides/" + id; },
      reservation: function (rideId, e164) { return "carpool_private/reservations/" + rideId + "_" + core.phoneHash16(e164); },
      limit: function (key) { return "carpool_private/limits/" + key; },
      series: function (id) { return "carpool_private/series/" + id; }
    };
  }
  const base = "carpool_groups/" + g;
  return {
    groupId: g,
    config: base + "/private/config",
    groupMeta: base,
    broadcastIndex: base + "/private/broadcast_index",
    memberIndex: base + "/private/member_index",
    blockIndex: base + "/private/block_index",
    limitIndex: base + "/private/limit_index",
    audience: function (id) { return base + "/audience/" + id; },
    phone: function (e164) { return base + "/phones/" + core.phoneHash16(e164); },
    block: function (hash) { return base + "/blocks/" + hash; },
    ridePrivate: function (id) { return base + "/rides/" + id; },
    ridePublic: function (id) { return base + "/public_rides/" + id; },
    reservation: function (rideId, e164) { return base + "/reservations/" + rideId + "_" + core.phoneHash16(e164); },
    limit: function (key) { return base + "/limits/" + key; },
    series: function (id) { return base + "/series/" + id; }
  };
}

async function groupAccessError(tx, p) {
  if (p.groupId === "default") return "";
  const meta = await tx.get(p.groupMeta);
  if (!meta) return "This community group was not found.";
  if (meta.status === "pending") return "This community group is waiting for approval.";
  if (meta.status === "suspended") return "This community group is currently paused.";
  return "";
}

async function loadPlatformConfig(tx, now) {
  const stored = await tx.get("carpool_platform/config") || {};
  const cap = Number.isInteger(Number(stored.platformDailySmsCap)) ? Math.max(0, Number(stored.platformDailySmsCap)) : 2000;
  const maxGroups = Number.isInteger(Number(stored.maxGroupsPerAccount)) ? Math.max(1, Math.min(20, Number(stored.maxGroupsPerAccount))) : 1;
  const budget = core.smsBudget({ dailySmsCap: cap, dailySmsDay: stored.dailySmsDay, dailySmsSent: stored.dailySmsSent }, now);
  const supportNote = core.collapse(core.stripTags(stored.platformSupportNote || "")).slice(0, 80) || PLATFORM_SUPPORT_NOTE;
  const maintenanceMessage = core.collapse(core.stripTags(stored.maintenanceMessage || "")).slice(0, 200);
  const parsedPhone = stored.platformAdminPhone ? core.normalizePhone(stored.platformAdminPhone) : { ok: false };
  const completeInterval = [5, 10, 15, 30].indexOf(Number(stored.completeTripsIntervalMinutes)) !== -1
    ? Number(stored.completeTripsIntervalMinutes)
    : 5;
  const retainInterval = [24, 48, 72].indexOf(Number(stored.retainTripsIntervalHours)) !== -1
    ? Number(stored.retainTripsIntervalHours)
    : 24;
  return {
    platformEnabled: stored.platformEnabled !== false,
    iosThemeEnabled: stored.iosThemeEnabled === true,
    broadcastSmsEnabled: stored.broadcastSmsEnabled !== false,
    needARideEnabled: stored.needARideEnabled === true,
    maintenanceMessage: maintenanceMessage,
    platformSupportNote: supportNote,
    platformAdminEmail: core.cleanEmail(stored.platformAdminEmail) || SUPERADMIN_EMAIL,
    superAdminEmails: core.cleanAdminEmails(stored.superAdminEmails, true, SUPERADMIN_EMAIL),
    platformAdminPhone: parsedPhone.ok ? parsedPhone.e164 : PLATFORM_ADMIN_PHONE,
    platformDailySmsCap: cap,
    maxGroupsPerAccount: maxGroups,
    dailySmsDay: budget.day,
    dailySmsSent: budget.sent,
    completeTripsEnabled: stored.completeTripsEnabled !== false,
    completeTripsIntervalMinutes: completeInterval,
    lastCompleteRunAt: Number(stored.lastCompleteRunAt) || 0,
    retainTripsEnabled: stored.retainTripsEnabled !== false,
    retainTripsIntervalHours: retainInterval,
    lastRetainRunAt: Number(stored.lastRetainRunAt) || 0,
    addressValidationEnabled: stored.addressValidationEnabled === true,
    routeDistanceEnabled: stored.addressValidationEnabled === true && stored.routeDistanceEnabled === true,
    placeNamesEnabled: stored.addressValidationEnabled === true && stored.placeNamesEnabled === true,
    mapboxToken: cleanMapboxToken(stored.mapboxToken)
  };
}

function cleanMapboxToken(raw) {
  const text = String(raw || "").trim();
  if (!text || text.length > 256 || !/^(pk|sk)\./.test(text)) return "";
  return text;
}

function addressSettings(raw) {
  if (!raw || typeof raw !== "object") return null;
  const enabled = raw.addressValidationEnabled === true;
  return {
    addressValidationEnabled: enabled,
    routeDistanceEnabled: enabled && raw.routeDistanceEnabled === true,
    placeNamesEnabled: enabled && raw.placeNamesEnabled === true,
    mapboxToken: cleanMapboxToken(raw.mapboxToken)
  };
}

function addressGate(storedSettings, platform) {
  const dedicated = addressSettings(storedSettings);
  const enabled = dedicated ? dedicated.addressValidationEnabled : !!(platform && platform.addressValidationEnabled);
  const distance = dedicated ? dedicated.routeDistanceEnabled : !!(platform && platform.routeDistanceEnabled);
  const placeNames = dedicated ? dedicated.placeNamesEnabled : !!(platform && platform.placeNamesEnabled);
  return {
    enabled: enabled,
    distance: enabled && distance,
    placeNames: enabled && placeNames,
    token: (dedicated && dedicated.mapboxToken) || (platform && platform.mapboxToken) || ""
  };
}

const DISTANCE_PROOF_MS = 2 * 60 * 60 * 1000;
const MAX_DISTANCE_METERS = 5000000;

function positiveMeters(raw) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_DISTANCE_METERS) return 0;
  return n;
}

function cleanMapboxId(raw) {
  const id = String(raw || "").trim();
  if (!/^[A-Za-z0-9._~-]{8,256}$/.test(id)) return "";
  return id;
}

function signDistance(token, from, to, meters, exp) {
  const body = ["v1", core.collapse(from), core.collapse(to), String(meters), String(exp)].join("\n");
  return crypto.createHmac("sha256", token).update(body).digest("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function distanceProof(token, from, to, meters, exp) {
  return String(exp) + "." + String(meters) + "." + signDistance(token, from, to, meters, exp);
}

function acceptedDistance(gate, from, to, proof, now) {
  if (!gate || gate.enabled !== true || gate.distance !== true || !gate.token) return 0;
  const text = String(proof || "");
  if (!text || text.length > 200) return 0;
  const first = text.indexOf(".");
  const second = first === -1 ? -1 : text.indexOf(".", first + 1);
  if (first < 1 || second < 0) return 0;
  const exp = Number(text.slice(0, first));
  const meters = positiveMeters(text.slice(first + 1, second));
  const mac = text.slice(second + 1);
  const clock = Number(now) || Date.now();
  if (!meters || !Number.isFinite(exp) || exp <= clock || exp > clock + DISTANCE_PROOF_MS + 60000) return 0;
  const fromText = core.collapse(from);
  const toText = core.collapse(to);
  if (!fromText || !toText || fromText === toText) return 0;
  const direct = signDistance(gate.token, fromText, toText, meters, exp);
  const swapped = signDistance(gate.token, toText, fromText, meters, exp);
  if (core.timingSafeEqual(mac, direct) || core.timingSafeEqual(mac, swapped)) return meters;
  return 0;
}

function borrowedDistance(ride, from, to) {
  const meters = positiveMeters(ride && ride.distanceMeters);
  if (!meters) return 0;
  const a = core.collapse(from);
  const b = core.collapse(to);
  const left = core.collapse(ride.from);
  const right = core.collapse(ride.to);
  if ((a === left && b === right) || (a === right && b === left)) return meters;
  return 0;
}

function canSendBoth(config, platform, now) {
  return core.canSend(config, now) && (!platform || platform.dailySmsSent < platform.platformDailySmsCap);
}

async function loadConfig(tx, now, p) {
  const path = p ? p.config : "settings/carpool_config";
  const stored = await tx.get(path);
  const config = core.clampConfig(stored || {}, { groupId: p ? p.groupId : "default" });
  const budget = core.smsBudget(config, now);
  config.dailySmsDay = budget.day;
  config.dailySmsSent = budget.sent;
  return config;
}

function bumpSms(config, platform) {
  config.dailySmsSent += 1;
  if (platform) platform.dailySmsSent += 1;
  return config;
}

function saveConfig(tx, config, p, platform) {
  const path = p ? p.config : "settings/carpool_config";
  tx.set(path, {
    enabled: config.enabled,
    requireRideApproval: config.requireRideApproval,
    membersOnly: config.membersOnly === true,
    adminEmails: config.adminEmails,
    contactEmail: config.contactEmail,
    supportNote: config.supportNote,
    postRideThankYouSms: config.postRideThankYouSms === true,
    dailySmsCap: config.dailySmsCap,
    dailySmsSent: config.dailySmsSent,
    dailySmsDay: config.dailySmsDay,
    maxSeats: config.maxSeats,
    horizonDays: config.horizonDays,
    maxMessagesPerRide: config.maxMessagesPerRide,
    maxPostsPerPhonePerDay: config.maxPostsPerPhonePerDay,
    maxActiveReservationsPerPhone: config.maxActiveReservationsPerPhone,
    maxSmsPerRecord: config.maxSmsPerRecord,
    resendCooldownSec: config.resendCooldownSec,
    searchTown: config.searchTown || ""
  });
  if (platform) tx.set("carpool_platform/config", platform);
}

function shortRoute(from, to) {
  const f = String(from || "").trim().slice(0, 14);
  const t = String(to || "").trim().slice(0, 14);
  return f && t ? f + "-" + t : (f || t || "trip");
}

function queueText(outbox, to, body, triggerType, groupId) {
  const msg = { to: to, body: body, triggerType: triggerType, shopSlug: "jumpin" };
  if (groupId) msg.groupId = groupId;
  outbox.push(msg);
}

function freshTexts() { return []; }

function withOutbox(result, texts, groupId) {
  result.outbox = arr(texts).map(function (item) {
    return groupId && !item.groupId ? Object.assign({}, item, { groupId: groupId }) : item;
  });
  return result;
}

async function rememberRide(tx, ride, riders, p) {
  const idxPath = p ? p.broadcastIndex : "carpool_private/broadcast_index";
  const index = await tx.get(idxPath) || { rides: [], audience: [] };
  const summary = {
    rideId: ride.rideId,
    kind: ride.kind || "offer",
    status: ride.status,
    departAt: ride.departAt,
    driverName: ride.driverName,
    phoneLast4: core.last4(ride.driverPhoneE164),
    driverPhoneE164: ride.driverPhoneE164,
    requesterName: ride.requesterName || "",
    requesterPhoneE164: ride.requesterPhoneE164 || "",
    seatsRequested: Number(ride.seatsRequested) || 0,
    from: ride.from || "",
    to: ride.to || "",
    note: ride.note || "",
    seatsLeft: ride.seatsLeft,
    seatsTotal: ride.seatsTotal,
    timeZone: ride.timeZone || "UTC",
    riders: arr(riders).filter(function (row) { return row.status === "active" && row.phoneE164; }).map(function (row) {
      return { phoneE164: row.phoneE164, name: row.name || "", phoneLast4: core.last4(row.phoneE164), status: "active" };
    })
  };
  index.rides = arr(index.rides).filter(function (row) { return row.rideId !== ride.rideId; });
  index.rides.push(summary);
  tx.set(idxPath, index);
}

async function rememberAudience(tx, e164, optOut, p) {
  const idxPath = p ? p.broadcastIndex : "carpool_private/broadcast_index";
  const index = await tx.get(idxPath) || { rides: [], audience: [] };
  const audience = arr(index.audience).filter(function (row) { return row.phoneE164 !== e164; });
  audience.push({ phoneE164: e164, smsOptOut: optOut === true });
  index.audience = audience;
  tx.set(idxPath, index);
}

async function touchAudience(tx, e164, name, role, now, p) {
  const id = core.phoneHash16(e164);
  const key = p ? p.audience(id) : ("carpool_private/audience/" + id);
  const prev = await tx.get(key) || { roles: [], smsOptOut: false };
  const roles = Array.isArray(prev.roles) ? prev.roles.slice() : [];
  if (roles.indexOf(role) === -1) roles.push(role);
  const next = {
    displayName: name || prev.displayName || "",
    phoneE164: e164,
    phoneLast4: core.last4(e164),
    roles: roles,
    smsOptOut: false,
    updatedAt: now
  };
  tx.set(key, next);
  await rememberAudience(tx, e164, next.smsOptOut, p);
}

function activeRiders(list) {
  return arr(list).filter(function (row) { return row.status === "active"; });
}

function publicRider(row) {
  return {
    reservationId: row.reservationId,
    seats: Number(row.seats) || 1,
    driverSeenAt: row.driverSeenAt || 0,
    status: "active"
  };
}

function scrubPublicRiders(riders) {
  return activeRiders(riders).map(publicRider);
}

function scrubSystemMessage(message) {
  if (!message || message.kind !== "system" || typeof message.text !== "string") return message;
  let next = message.text;
  next = next.replace(/^.+ reserved (\d+) seats\.$/, "$1 seats were reserved.");
  next = next.replace(/^.+ reserved a seat\.$/, "A seat was reserved.");
  next = next.replace(/^.+ updated to (\d+ seats?)\.$/, "A passenger updated to $1.");
  next = next.replace(/^.+ removed by driver \((.+)\)$/, "A passenger was removed by driver ($1).");
  next = next.replace(/^.+ updated to (\d+ seats?) by driver \((.+)\)$/, "A passenger was updated to $1 by driver ($2).");
  const cancelled = /^(.+) cancelled\.$/.exec(next);
  if (cancelled && cancelled[1] !== "Trip" && cancelled[1] !== "Ride request" && cancelled[1] !== "Request" && cancelled[1] !== "A passenger") {
    next = "A passenger cancelled.";
  }
  if (next === message.text) return message;
  return Object.assign({}, message, { text: next });
}

function needsPublicSeal(pub) {
  if (!pub || pub.status === "missing") return false;
  if (arr(pub.riders).some(function (row) { return row && (row.name || row.dropoff); })) return true;
  return arr(pub.messages).some(function (message) {
    return message && scrubSystemMessage(message).text !== message.text;
  });
}

function sealPublic(pub) {
  if (!pub || typeof pub !== "object" || pub.status === "missing") return pub;
  pub.riders = scrubPublicRiders(pub.riders);
  if (pub.messages) pub.messages = arr(pub.messages).map(scrubSystemMessage);
  return pub;
}

async function memberError(tx, config, e164, p) {
  if (!config.membersOnly) return "";
  const pack = await tx.get(p ? p.memberIndex : "carpool_private/member_index") || { members: [] };
  const hash = core.phoneHash16(e164);
  if (arr(pack.members).some(function (m) { return m.phoneHash === hash; })) return "";
  const contact = config.contactEmail || SUPERADMIN_EMAIL;
  const base = "JumpIn is for approved community members only. Please contact the administrator at " + contact + " to be added.";
  if (!p || p.groupId === "default") return base + " If your neighborhood uses its own group, open the ?g=... link from your organizer.";
  return base;
}

function postRide(db, input, now, rng) {
  const checked = core.postErrors(input || {});
  if (checked.error) return Promise.resolve({ ok: false, field: checked.field, error: checked.error });
  const fields = checked.value;
  let parsed = null;
  try { parsed = core.zonedToUtc(fields.date, fields.time, input.timeZone); } catch (err) { parsed = null; }
  if (parsed == null) {
    return Promise.resolve({ ok: false, field: "time", error: "Choose a later time." });
  }
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: false, error: gErr };
    const texts = freshTexts();
    const platform = await loadPlatformConfig(tx, now);
    const gate = addressGate(await tx.get("carpool_platform/mapbox"), platform);
    if (!platform.platformEnabled) return { ok: false, error: platform.maintenanceMessage || "JumpIn is temporarily paused for maintenance." };
    const config = await loadConfig(tx, now, p);
    if (!config.enabled) return { ok: false, error: "JumpIn is not open yet." };
    const idemKey = input && input.idempotencyKey ? String(input.idempotencyKey) : "";
    if (idemKey) {
      const existingIdem = await tx.get(p.limit("post_" + idemKey));
      if (existingIdem && existingIdem.expiresAt > now) {
        return { ok: true, already: true, rideId: existingIdem.rideId, secret: existingIdem.secret, status: existingIdem.status, textSent: false, texts: [] };
      }
    }
    const depart = core.departureError(fields.date, fields.time, input.timeZone, now, config.horizonDays);
    if (depart.error) return { ok: false, field: "time", error: depart.error };
    if (fields.seats > config.maxSeats) return { ok: false, field: "seats", error: "Choose seats from 1 to " + config.maxSeats + "." };
    if (await tx.get(p.block(core.phoneHash16(fields.phone)))) return { ok: false, error: "You can't post a ride right now." };
    const notMember = await memberError(tx, config, fields.phone, p);
    if (notMember) return { ok: false, field: "phone", error: notMember, memberDenied: true, contactEmail: config.contactEmail };
    const phone = await tx.get(p.phone(fields.phone)) || { postsDay: core.utcDay(now), postsToday: 0, activeReservations: 0 };
    const today = core.postsToday(phone, now);
    if (today >= config.maxPostsPerPhonePerDay) return { ok: false, error: "You already posted " + config.maxPostsPerPhonePerDay + " trips today." };
    const rideId = core.randomId("ride_", rng);
    const secret = core.randomSecret(rng);
    const status = config.requireRideApproval ? "pending" : "open";
    const ride = {
      rideId: rideId,
      status: status,
      driverName: fields.name,
      driverPhoneE164: fields.phone,
      driverTokenHash: core.hashSecret(secret),
      tokenIssuedAt: now,
      idempotencyKey: input.idempotencyKey || "",
      idempotencySecret: secret,
      idempotencyExpiresAt: now + core.IDEMPOTENCY_MS,
      from: fields.from,
      to: fields.to,
      departAt: depart.departAt,
      durationMinutes: fields.durationMinutes,
      timeZone: input.timeZone,
      seatsTotal: fields.seats,
      seatsLeft: fields.seats,
      rideCost: fields.rideCost || 0,
      note: fields.note,
      vehicle: fields.vehicle || "",
      driverTripCount: Number(phone.completedTrips) || 0,
      smsSent: 0,
      activeReservationDocIds: [],
      createdAt: now,
      cancelledAt: null,
      completedAt: null
    };
    const message = core.systemMessage("Trip posted.", now, 1);
    const outRide = input && input.outboundRideId ? await tx.get(p.ridePrivate(input.outboundRideId)) : null;
    const prevRet = outRide && outRide.returnRideId ? await tx.get(p.ridePrivate(outRide.returnRideId)) : null;
    if (outRide && outRide.driverPhoneE164 === fields.phone && outRide.status !== "cancelled" && (!outRide.returnRideId || (prevRet && prevRet.status === "cancelled"))) {
      ride.outboundRideId = outRide.rideId;
      outRide.returnRideId = rideId;
      const outPub = await tx.get(p.ridePublic(outRide.rideId));
      if (outPub) {
        outPub.returnRideId = rideId;
        tx.set(p.ridePublic(outRide.rideId), sealPublic(outPub));
      }
      tx.set(p.ridePrivate(outRide.rideId), outRide);
    }
    const meters = acceptedDistance(gate, fields.from, fields.to, input && input.distanceProof, now) || borrowedDistance(outRide, fields.from, fields.to);
    if (meters) ride.distanceMeters = meters;
    const pub = core.publicRide(ride, [], [message]);
    pub.updatedAt = now;
    const sent = canSendBoth(config, platform, now);
    if (sent) {
      ride.smsSent = 1;
      bumpSms(config, platform);
      const routeTag = shortRoute(fields.from, fields.to);
      const body = status === "pending"
        ? "JumpIn pending (" + routeTag + "): " + manageUrl("trip", rideId, secret, rideId, p.groupId)
        : "JumpIn posted (" + routeTag + "): " + manageUrl("trip", rideId, secret, rideId, p.groupId);
      queueText(texts, fields.phone, body, "CARPOOL_DRIVER_LINK");
    }
    phone.postsDay = core.utcDay(now);
    phone.postsToday = today + 1;
    phone.updatedAt = now;
    tx.set(p.ridePrivate(rideId), ride);
    tx.set(p.ridePublic(rideId), sealPublic(pub));
    tx.set(p.phone(fields.phone), phone);
    if (idemKey) {
      tx.set(p.limit("post_" + idemKey), { rideId: rideId, secret: secret, status: status, expiresAt: now + core.IDEMPOTENCY_MS });
    }
    await touchAudience(tx, fields.phone, fields.name, "driver", now, p);
    await rememberRide(tx, ride, [], p);
    saveConfig(tx, config, p, sent ? platform : null);
    return {
      ok: true,
      rideId: rideId,
      secret: secret,
      status: status,
      textSent: sent,
      texts: texts,
      error: sent ? "" : "Trip posted on this browser. Text could not be sent right now."
    };
  }).then(function (result) {
    return withOutbox(result, result.texts, gidOf(input));
  });
}

function reserveSeat(db, input, now, rng) {
  const checked = core.reserveErrors(input || {});
  if (checked.error) return Promise.resolve({ ok: false, field: checked.field, error: checked.error });
  const fields = checked.value;
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: false, error: gErr };
    const texts = freshTexts();
    const platform = await loadPlatformConfig(tx, now);
    if (!platform.platformEnabled) return { ok: false, error: platform.maintenanceMessage || "JumpIn is temporarily paused for maintenance." };
    const config = await loadConfig(tx, now, p);
    if (!config.enabled) return { ok: false, error: "JumpIn is not open yet." };
    const ride = await tx.get(p.ridePrivate(input.rideId));
    if (!ride) return { ok: false, error: "This ride is not available." };
    if (ride.status === "cancelled") return { ok: false, error: "This trip was cancelled." };
    if (ride.status === "rejected") return { ok: false, error: "This trip was not approved." };
    if (ride.status === "pending") return { ok: false, error: "Waiting for approval." };
    if (ride.status !== "open" || ride.departAt <= now) return { ok: false, error: "This trip has already left." };
    if (ride.kind === "request") return { ok: false, error: "This ride still needs a driver." };
    if (fields.phone === ride.driverPhoneE164) return { ok: false, error: "The driver already has this trip." };
    const returnRideId = input && input.returnRideId && input.returnRideId !== ride.rideId ? String(input.returnRideId) : "";
    const retRide = returnRideId ? await tx.get(p.ridePrivate(returnRideId)) : null;
    const retKey = retRide ? p.reservation(retRide.rideId, fields.phone) : "";
    const retExisting = retKey ? await tx.get(retKey) : null;
    const key = p.reservation(ride.rideId, fields.phone);
    const existing = await tx.get(key);
    if (existing && existing.status === "active") {
      const sameKey = input.idempotencyKey && existing.idempotencyKey === input.idempotencyKey;
      if (sameKey && existing.idempotencySecret && existing.idempotencyExpiresAt > now) {
        const retMatch = retRide && retExisting && retExisting.status === "active" && retExisting.idempotencyKey === input.idempotencyKey && retExisting.idempotencySecret && retExisting.idempotencyExpiresAt > now;
        return {
          ok: true,
          reservationId: existing.reservationId,
          secret: existing.idempotencySecret,
          already: true,
          returnBooking: retMatch ? {
            rideId: retRide.rideId,
            reservationId: retExisting.reservationId,
            secret: retExisting.idempotencySecret,
            seatsLeft: retRide.seatsLeft,
            from: retRide.from,
            to: retRide.to,
            departAt: retRide.departAt,
            timeZone: retRide.timeZone
          } : null,
          textSent: false
        };
      }
      return { ok: false, error: "You already have this seat." };
    }
    const requested = fields.seats || 1;
    if (ride.seatsLeft < requested) {
      return {
        ok: false,
        error: ride.seatsLeft < 1
          ? "That seat was just taken."
          : (ride.seatsLeft === 1 ? "Only 1 seat is left." : "Only " + ride.seatsLeft + " seats are left.")
      };
    }
    const notMember = await memberError(tx, config, fields.phone, p);
    if (notMember) return { ok: false, field: "phone", error: notMember, memberDenied: true, contactEmail: config.contactEmail };
    if (returnRideId) {
      if (!retRide || retRide.status !== "open" || retRide.departAt <= now || retRide.kind === "request") {
        return { ok: false, error: "Return trip is no longer available." };
      }
      if (fields.phone === retRide.driverPhoneE164) return { ok: false, error: "The driver already has the return trip." };
      if (retRide.seatsLeft < requested) {
        return {
          ok: false,
          error: retRide.seatsLeft < 1
            ? "Return trip is now full."
            : (retRide.seatsLeft === 1 ? "Only 1 seat is left on return trip." : "Only " + retRide.seatsLeft + " seats are left on return trip.")
        };
      }
    }
    const phone = await tx.get(p.phone(fields.phone)) || { postsDay: core.utcDay(now), postsToday: 0, activeReservations: 0 };
    if (core.activeReservations(phone) + (retRide ? 2 : 1) > config.maxActiveReservationsPerPhone) {
      return { ok: false, error: "You already have " + config.maxActiveReservationsPerPhone + " upcoming seats." };
    }
    if (retExisting && retExisting.status === "active") {
      return { ok: false, error: "You already have a seat on the return trip." };
    }
    const secret = core.randomSecret(rng);
    const reservationId = core.randomId("rsv_", rng);
    const reservation = {
      reservationId: reservationId,
      rideId: ride.rideId,
      name: fields.name,
      phoneE164: fields.phone,
      seats: requested,
      dropoff: fields.dropoff || "",
      status: "active",
      tokenHash: core.hashSecret(secret),
      tokenIssuedAt: now,
      idempotencyKey: input.idempotencyKey || "",
      idempotencySecret: secret,
      idempotencyExpiresAt: now + core.IDEMPOTENCY_MS,
      smsSent: 0,
      createdAt: existing ? existing.createdAt : now,
      cancelledAt: null
    };
    ride.seatsLeft -= requested;
    if (ride.activeReservationDocIds.indexOf(key) === -1) ride.activeReservationDocIds.push(key);
    phone.activeReservations = core.activeReservations(phone) + 1;
    phone.updatedAt = now;
    const pub = await tx.get(p.ridePublic(ride.rideId)) || core.publicRide(ride, [], []);
    pub.seatsLeft = ride.seatsLeft;
    pub.riders = activeRiders(pub.riders).concat([{ reservationId: reservationId, seats: requested, driverSeenAt: input.driverAck === true ? now : 0, status: "active" }]);
    const reserveMsg = requested === 1 ? "A seat was reserved." : (requested + " seats were reserved.");
    pub.messages = arr(pub.messages).concat([core.systemMessage(reserveMsg, now, pub.messages.length + 1)]);
    pub.updatedAt = now;
    pub.status = ride.status;
    let returnBooking = null;
    let retReservation = null;
    let retPub = null;
    if (retRide) {
      const retSecret = core.randomSecret(rng);
      const retResId = core.randomId("rsv_", rng);
      retReservation = {
        reservationId: retResId,
        rideId: retRide.rideId,
        name: fields.name,
        phoneE164: fields.phone,
        seats: requested,
        dropoff: "",
        status: "active",
        tokenHash: core.hashSecret(retSecret),
        tokenIssuedAt: now,
        idempotencyKey: input.idempotencyKey || "",
        idempotencySecret: retSecret,
        idempotencyExpiresAt: now + core.IDEMPOTENCY_MS,
        smsSent: 0,
        createdAt: retExisting ? retExisting.createdAt : now,
        cancelledAt: null
      };
      retRide.seatsLeft -= requested;
      if (retRide.activeReservationDocIds.indexOf(retKey) === -1) retRide.activeReservationDocIds.push(retKey);
      phone.activeReservations = core.activeReservations(phone) + 1;
      retPub = await tx.get(p.ridePublic(retRide.rideId)) || core.publicRide(retRide, [], []);
      retPub.seatsLeft = retRide.seatsLeft;
      retPub.riders = activeRiders(retPub.riders).concat([{ reservationId: retResId, seats: requested, driverSeenAt: 0, status: "active" }]);
      retPub.messages = arr(retPub.messages).concat([core.systemMessage(reserveMsg, now, arr(retPub.messages).length + 1)]);
      retPub.updatedAt = now;
      retPub.status = retRide.status;
      returnBooking = {
        rideId: retRide.rideId,
        reservationId: retResId,
        secret: retSecret,
        seatsLeft: retRide.seatsLeft,
        from: retRide.from,
        to: retRide.to,
        departAt: retRide.departAt,
        timeZone: retRide.timeZone
      };
    }
    const sent = canSendBoth(config, platform, now);
    if (sent) {
      reservation.smsSent = 1;
      bumpSms(config, platform);
      const seatWord = requested === 1 ? "seat" : (requested + " seats");
      const outUrl = manageUrl("seat", reservationId, secret, ride.rideId, p.groupId);
      queueText(texts, fields.phone, "JumpIn " + seatWord + " (" + shortRoute(ride.from, ride.to) + "): " + outUrl, "CARPOOL_RIDER_LINK");
      if (retReservation && canSendBoth(config, platform, now)) {
        retReservation.smsSent = 1;
        bumpSms(config, platform);
        queueText(texts, fields.phone, "JumpIn return " + seatWord + " (" + shortRoute(retRide.from, retRide.to) + "): " + manageUrl("seat", returnBooking.reservationId, returnBooking.secret, retRide.rideId, p.groupId), "CARPOOL_RIDER_LINK");
      }
    }
    tx.set(key, reservation);
    tx.set(p.ridePrivate(ride.rideId), ride);
    tx.set(p.ridePublic(ride.rideId), sealPublic(pub));
    if (retRide) {
      tx.set(retKey, retReservation);
      tx.set(p.ridePrivate(retRide.rideId), retRide);
      tx.set(p.ridePublic(retRide.rideId), sealPublic(retPub));
      const retRiderRows = [];
      for (let i = 0; i < retRide.activeReservationDocIds.length; i++) {
        const docId = retRide.activeReservationDocIds[i];
        const row = docId === retKey ? retReservation : await tx.get(docId);
        if (row && row.status === "active") retRiderRows.push({ phoneE164: row.phoneE164, name: row.name || "", status: "active" });
      }
      await rememberRide(tx, retRide, retRiderRows, p);
    }
    tx.set(p.phone(fields.phone), phone);
    await touchAudience(tx, fields.phone, fields.name, "rider", now, p);
    const riderRows = [];
    for (let i = 0; i < ride.activeReservationDocIds.length; i++) {
      const docId = ride.activeReservationDocIds[i];
      const row = docId === key ? reservation : await tx.get(docId);
      if (row && row.status === "active") riderRows.push({ phoneE164: row.phoneE164, name: row.name || "", status: "active" });
    }
    await rememberRide(tx, ride, riderRows, p);
    saveConfig(tx, config, p, sent ? platform : null);
    return {
      ok: true,
      reservationId: reservationId,
      secret: secret,
      seatsLeft: ride.seatsLeft,
      returnBooking: returnBooking,
      textSent: sent,
      texts: texts,
      error: sent ? "" : "Seat saved on this browser. Text could not be sent right now."
    };
  }).then(function (result) {
    return withOutbox(result, result.texts, gidOf(input));
  });
}

function assertSecret(presented, hash) {
  if (!presented || !hash || !core.timingSafeEqual(core.hashSecret(presented), hash)) return false;
  return true;
}

function updateSeat(db, input, now) {
  const seats = Number(input && input.seats);
  if (!Number.isInteger(seats) || seats < 1 || seats > 6) {
    return Promise.resolve({ ok: false, error: "Choose seats from 1 to 6." });
  }
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: false, error: gErr };
    const texts = freshTexts();
    const platform = await loadPlatformConfig(tx, now);
    const config = await loadConfig(tx, now, p);
    const key = await findReservationKey(tx, input, p);
    const reservation = key ? await tx.get(key) : null;
    if (!reservation || !assertSecret(input.secret, reservation.tokenHash)) return { ok: false, error: GENERIC_LINK };
    const ride = await tx.get(p.ridePrivate(reservation.rideId));
    if (!ride || ride.departAt <= now) return { ok: false, error: "This trip has already left." };
    if (ride.status !== "open" || reservation.status !== "active") return { ok: false, error: GENERIC_LINK };
    const oldSeats = Number(reservation.seats) || 1;
    const delta = seats - oldSeats;
    if (delta === 0) return { ok: true, already: true, seats: seats };
    if (delta > 0 && !config.enabled) return { ok: false, error: "JumpIn is not open yet." };
    if (delta > 0 && ride.seatsLeft < delta) {
      return {
        ok: false,
        error: ride.seatsLeft < 1
          ? "No extra seats are left."
          : (ride.seatsLeft === 1 ? "Only 1 more seat is left." : "Only " + ride.seatsLeft + " more seats are left.")
      };
    }
    const pub = await tx.get(p.ridePublic(ride.rideId));
    const riderRows = [];
    reservation.seats = seats;
    ride.seatsLeft = Math.max(0, Math.min(Number(ride.seatsTotal) || 0, (Number(ride.seatsLeft) || 0) - delta));
    for (let i = 0; i < ride.activeReservationDocIds.length; i++) {
      const docId = ride.activeReservationDocIds[i];
      const row = docId === key ? reservation : await tx.get(docId);
      if (row && row.status === "active") riderRows.push({ phoneE164: row.phoneE164, name: row.name || "", status: "active" });
    }
    if (pub) {
      pub.seatsLeft = ride.seatsLeft;
      pub.riders = arr(pub.riders).map(function (row) {
        if (row.reservationId === reservation.reservationId) return { reservationId: row.reservationId, seats: seats, driverSeenAt: delta > 0 ? 0 : (row.driverSeenAt || 0), status: "active" };
        return row;
      });
      const word = seats === 1 ? "1 seat." : (seats + " seats.");
      pub.messages = arr(pub.messages).concat([core.systemMessage("A passenger updated to " + word, now, arr(pub.messages).length + 1)]);
      pub.updatedAt = now;
      tx.set(p.ridePublic(ride.rideId), sealPublic(pub));
    }
    if (ride.driverPhoneE164 && canSendBoth(config, platform, now)) {
      bumpSms(config, platform);
      queueText(texts, ride.driverPhoneE164, "JumpIn (" + shortRoute(ride.from, ride.to) + "): " + reservation.name + " updated seats to " + seats + ". " + manageUrl("ride", ride.rideId, "", "", p.groupId), "CARPOOL_SEAT_UPDATED");
    }
    notifyWaitlist(ride, config, platform, now, texts, p);
    tx.set(key, reservation);
    tx.set(p.ridePrivate(ride.rideId), ride);
    await rememberRide(tx, ride, riderRows, p);
    if (texts.length) saveConfig(tx, config, p, platform);
    return { ok: true, seats: seats, seatsLeft: ride.seatsLeft, ride: pub, texts: texts };
  }).then(function (result) {
    return withOutbox(result, result.texts, gidOf(input));
  });
}

function notifyWaitlist(ride, config, platform, now, texts, p) {
  const list = arr(ride && ride.waitlistPhones);
  if (!list.length || (Number(ride && ride.seatsLeft) || 0) < 1) return false;
  ride.waitlistPhones = [];
  const body = "JumpIn (" + shortRoute(ride.from, ride.to) + "): Seat open! " + manageUrl("ride", ride.rideId, "", "", p.groupId);
  for (let i = 0; i < list.length; i++) {
    if (!canSendBoth(config, platform, now)) break;
    bumpSms(config, platform);
    queueText(texts, list[i], body, "CARPOOL_SEAT_OPEN");
  }
  return true;
}

function joinWaitlist(db, input, now) {
  const parsed = core.normalizePhone(input && input.phone);
  if (!parsed.ok) return Promise.resolve({ ok: false, field: "phone", error: parsed.error });
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: false, error: gErr };
    const platform = await loadPlatformConfig(tx, now);
    if (!platform.platformEnabled) return { ok: false, error: platform.maintenanceMessage || "JumpIn is temporarily paused for maintenance." };
    const config = await loadConfig(tx, now, p);
    if (!config.enabled) return { ok: false, error: "JumpIn is not open yet." };
    const ride = await tx.get(p.ridePrivate(input && input.rideId));
    if (!ride || ride.status !== "open" || ride.departAt <= now) return { ok: false, error: "This trip is no longer open." };
    if ((Number(ride.seatsLeft) || 0) > 0) return { ok: false, error: "Seats are available now — reserve your seat!" };
    if (await tx.get(p.block(core.phoneHash16(parsed.e164)))) return { ok: false, error: "You can't join this waitlist right now." };
    const notMember = await memberError(tx, config, parsed.e164, p);
    if (notMember) return { ok: false, field: "phone", error: notMember, memberDenied: true, contactEmail: config.contactEmail };
    if (parsed.e164 === ride.driverPhoneE164) return { ok: false, error: "You are the driver of this trip." };
    const keys = arr(ride.activeReservationDocIds);
    for (let i = 0; i < keys.length; i++) {
      const row = await tx.get(keys[i]);
      if (row && row.status === "active" && row.phoneE164 === parsed.e164) {
        return { ok: false, error: "You already have a seat on this trip." };
      }
    }
    const list = arr(ride.waitlistPhones);
    if (list.indexOf(parsed.e164) !== -1) return { ok: true, already: true };
    if (list.length >= 15) return { ok: false, error: "Waitlist is full for this trip." };
    ride.waitlistPhones = list.concat([parsed.e164]);
    tx.set(p.ridePrivate(ride.rideId), ride);
    return { ok: true };
  });
}

function cancelSeat(db, input, now) {
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: false, error: gErr };
    const texts = freshTexts();
    const platform = await loadPlatformConfig(tx, now);
    const config = await loadConfig(tx, now, p);
    const key = await findReservationKey(tx, input, p);
    const reservation = key ? await tx.get(key) : null;
    if (!reservation || !assertSecret(input.secret, reservation.tokenHash)) return { ok: false, error: GENERIC_LINK };
    const ride = await tx.get(p.ridePrivate(reservation.rideId));
    if (!ride || ride.departAt <= now) return { ok: false, error: "This trip has already left." };
    if (ride.status === "cancelled" || reservation.status === "cancelled") return { ok: true, already: true };
    if (ride.status !== "open" && ride.status !== "pending") return { ok: false, error: GENERIC_LINK };
    reservation.status = "cancelled";
    reservation.cancelledAt = now;
    reservation.idempotencySecret = "";
    ride.seatsLeft = Math.min(Number(ride.seatsTotal) || 0, (Number(ride.seatsLeft) || 0) + (Number(reservation.seats) || 1));
    const phone = await tx.get(p.phone(reservation.phoneE164)) || { activeReservations: 0 };
    phone.activeReservations = Math.max(0, core.activeReservations(phone) - 1);
    const pub = await tx.get(p.ridePublic(ride.rideId));
    const riderRows = [];
    for (let i = 0; i < ride.activeReservationDocIds.length; i++) {
      const docId = ride.activeReservationDocIds[i];
      const row = docId === key ? reservation : await tx.get(docId);
      if (row && row.status === "active") riderRows.push({ phoneE164: row.phoneE164, name: row.name || "", status: "active" });
    }
    notifyWaitlist(ride, config, platform, now, texts, p);
    if (pub) {
      pub.seatsLeft = ride.seatsLeft;
      pub.riders = arr(pub.riders).map(function (row) {
        if (row.reservationId === reservation.reservationId) return { reservationId: row.reservationId, name: row.name, status: "cancelled" };
        return row;
      }).filter(function (row) { return row.status === "active"; });
      pub.messages = arr(pub.messages).concat([core.systemMessage("A passenger cancelled.", now, arr(pub.messages).length + 1)]);
      pub.updatedAt = now;
      tx.set(p.ridePublic(ride.rideId), sealPublic(pub));
    }
    tx.set(key, reservation);
    tx.set(p.ridePrivate(ride.rideId), ride);
    tx.set(p.phone(reservation.phoneE164), phone);
    await rememberRide(tx, ride, riderRows, p);
    if (texts.length) saveConfig(tx, config, p, platform);
    return { ok: true, texts: texts };
  }).then(function (result) {
    return withOutbox(result, result.texts, gidOf(input));
  });
}

function removeRider(db, input, now) {
  if (!input || !input.rideId || !input.reservationId) {
    return Promise.resolve({ ok: false, error: "Passenger not found." });
  }
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: false, error: gErr };
    const texts = freshTexts();
    const platform = await loadPlatformConfig(tx, now);
    const config = await loadConfig(tx, now, p);
    const ride = await tx.get(p.ridePrivate(input.rideId));
    if (!ride || !assertSecret(input.secret, ride.driverTokenHash)) return { ok: false, error: GENERIC_LINK };
    if (ride.departAt <= now) return { ok: false, error: "This trip has already left." };
    if (ride.status !== "open") return { ok: false, error: "This trip is not open." };
    const keys = arr(ride.activeReservationDocIds);
    let targetKey = "";
    let target = null;
    const riderRows = [];
    let remainingSeats = 0;
    for (let i = 0; i < keys.length; i++) {
      const row = await tx.get(keys[i]);
      if (!row) continue;
      if (row.reservationId === input.reservationId) {
        targetKey = keys[i];
        target = row;
      } else if (row.status === "active") {
        remainingSeats += Number(row.seats) || 1;
        riderRows.push({ phoneE164: row.phoneE164, name: row.name || "", status: "active" });
      }
    }
    if (!target) return { ok: false, error: "Passenger not found." };
    if (target.status === "cancelled") return { ok: true, already: true, seatsLeft: ride.seatsLeft };
    const oldSeats = Number(target.seats) || 1;
    const keepSeats = input.keepSeats == null ? 0 : Number(input.keepSeats);
    if (!Number.isInteger(keepSeats) || keepSeats < 0 || keepSeats > 6) {
      return { ok: false, error: "Choose seats from 0 to 6." };
    }
    if (keepSeats === oldSeats) return { ok: true, already: true, seatsLeft: ride.seatsLeft, keepSeats: keepSeats };
    if (keepSeats > 0 && remainingSeats + keepSeats > (Number(ride.seatsTotal) || 0)) {
      return { ok: false, error: "Not enough seats left on this trip." };
    }
    const freed = oldSeats - keepSeats;
    const pub = await tx.get(p.ridePublic(ride.rideId)) || core.publicRide(ride, [], []);
    const phone = await tx.get(p.phone(target.phoneE164)) || { activeReservations: 0 };
    if (keepSeats === 0) {
      target.status = "cancelled";
      target.cancelledAt = now;
      target.removedByDriver = true;
      target.idempotencySecret = "";
      phone.activeReservations = Math.max(0, core.activeReservations(phone) - 1);
      tx.set(p.phone(target.phoneE164), phone);
      pub.riders = arr(pub.riders).filter(function (row) { return row.reservationId !== target.reservationId; });
    } else {
      target.seats = keepSeats;
      riderRows.push({ phoneE164: target.phoneE164, name: target.name || "", status: "active" });
      pub.riders = arr(pub.riders).map(function (row) {
        if (row.reservationId === target.reservationId) return Object.assign({}, row, { seats: keepSeats });
        return row;
      });
    }
    ride.seatsLeft = Math.max(0, Math.min(Number(ride.seatsTotal) || 0, (Number(ride.seatsTotal) || 0) - (remainingSeats + keepSeats)));
    pub.seatsLeft = ride.seatsLeft;
    const deltaCount = Math.abs(freed);
    const deltaWord = deltaCount === 1 ? "1 seat" : deltaCount + " seats";
    const sysText = keepSeats === 0
      ? "A passenger was removed by driver (" + deltaWord + " freed)."
      : "A passenger was updated to " + (keepSeats === 1 ? "1 seat" : keepSeats + " seats") + " by driver (" + (freed > 0 ? deltaWord + " freed" : deltaWord + " added") + ").";
    pub.messages = arr(pub.messages).concat([core.systemMessage(sysText, now, arr(pub.messages).length + 1)]);
    pub.updatedAt = now;
    if (target.phoneE164 && canSendBoth(config, platform, now)) {
      bumpSms(config, platform);
      const body = keepSeats === 0
        ? "JumpIn (" + shortRoute(ride.from, ride.to) + "): Driver removed your seat. " + manageUrl("ride", ride.rideId, "", "", p.groupId)
        : "JumpIn (" + shortRoute(ride.from, ride.to) + "): Driver updated your seats to " + keepSeats + ". " + manageUrl("ride", ride.rideId, "", "", p.groupId);
      queueText(texts, target.phoneE164, body, keepSeats === 0 ? "CARPOOL_RIDER_REMOVED" : "CARPOOL_RIDER_UPDATED");
    }
    notifyWaitlist(ride, config, platform, now, texts, p);
    tx.set(targetKey, target);
    tx.set(p.ridePrivate(ride.rideId), ride);
    tx.set(p.ridePublic(ride.rideId), sealPublic(pub));
    await rememberRide(tx, ride, riderRows, p);
    saveConfig(tx, config, p, texts.length ? platform : null);
    return { ok: true, seatsLeft: ride.seatsLeft, keepSeats: keepSeats, ride: pub, texts: texts };
  }).then(function (result) {
    return withOutbox(result, result.texts, gidOf(input));
  });
}

async function findReservationKey(tx, input, p) {
  if (input.reservationDocId) return input.reservationDocId;
  if (input.rideId && input.phone) {
    const phone = core.normalizePhone(input.phone);
    return p.reservation(input.rideId, phone.ok ? phone.e164 : input.phone);
  }
  if (input.rideId && input.secret) {
    const ride = await tx.get(p.ridePrivate(input.rideId));
    const keys = arr(ride && ride.activeReservationDocIds);
    for (let i = 0; i < keys.length; i++) {
      const row = await tx.get(keys[i]);
      if (row && assertSecret(input.secret, row.tokenHash)) return keys[i];
    }
  }
  return input.reservationKey || "";
}

function completeTrip(db, input, now) {
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: false, error: gErr };
    const texts = freshTexts();
    const platform = await loadPlatformConfig(tx, now);
    const config = await loadConfig(tx, now, p);
    const ride = await tx.get(p.ridePrivate(input.rideId));
    if (!ride || !assertSecret(input.secret, ride.driverTokenHash)) return { ok: false, error: GENERIC_LINK };
    if (ride.status === "completed") return { ok: true, already: true, texts: [] };
    if (ride.status !== "open") return { ok: false, error: GENERIC_LINK };
    if (ride.departAt > now) return { ok: false, error: "You can complete this trip after it departs." };
    const pub = await tx.get(p.ridePublic(ride.rideId));
    const index = await tx.get(p.broadcastIndex) || { rides: [], audience: [] };
    const phones = [];
    const activeResDocs = [];
    let activeRiderCount = 0;
    const keys = arr(ride.activeReservationDocIds);
    for (let k = 0; k < keys.length; k++) {
      const res = await tx.get(keys[k]);
      if (res && res.status === "active") {
        activeRiderCount += 1;
        activeResDocs.push(res);
        if (!ride.thankYouSentAt && config.postRideThankYouSms && config.supportNote && res.phoneE164 && phones.indexOf(res.phoneE164) === -1) phones.push(res.phoneE164);
      }
    }
    if (!activeRiderCount) return { ok: false, error: "No active passengers remain on this trip. Use Cancel trip instead." };
    const drvPhone = ride.driverPhoneE164 ? (await tx.get(p.phone(ride.driverPhoneE164)) || { activeReservations: 0 }) : null;
    for (let k = 0; k < activeResDocs.length; k++) {
      const rDoc = activeResDocs[k];
      if (rDoc.phoneE164) {
        const rPhone = await tx.get(p.phone(rDoc.phoneE164)) || { activeReservations: 0 };
        rPhone.activeReservations = Math.max(0, core.activeReservations(rPhone) - 1);
        tx.set(p.phone(rDoc.phoneE164), rPhone);
      }
    }
    if (phones.length && ride.driverPhoneE164 && phones.indexOf(ride.driverPhoneE164) === -1) phones.unshift(ride.driverPhoneE164);
    ride.status = "completed";
    ride.completedAt = now;
    if (phones.length) {
      ride.thankYouSentAt = now;
      const body = "JumpIn ride done (" + shortRoute(ride.from, ride.to) + "). Free tool - chip in $1-$2: " + config.supportNote;
      phones.forEach(function (ph) {
        if (canSendBoth(config, platform, now)) {
          bumpSms(config, platform);
          queueText(texts, ph, body, "CARPOOL_THANKYOU", p.groupId);
        }
      });
    }
    if (pub) {
      pub.status = "completed";
      pub.messages = arr(pub.messages).concat([core.systemMessage("Trip completed.", now, arr(pub.messages).length + 1)]);
      pub.updatedAt = now;
      tx.set(p.ridePublic(ride.rideId), sealPublic(pub));
    }
    tx.set(p.ridePrivate(ride.rideId), ride);
    if (drvPhone) {
      drvPhone.completedTrips = (Number(drvPhone.completedTrips) || 0) + 1;
      drvPhone.updatedAt = now;
      tx.set(p.phone(ride.driverPhoneE164), drvPhone);
    }
    const rides = arr(index.rides);
    rides.forEach(function (row) {
      if (row.rideId === ride.rideId) row.status = "completed";
    });
    tx.set(p.broadcastIndex, { rides: rides, audience: arr(index.audience) });
    if (texts.length) saveConfig(tx, config, p, platform);
    return { ok: true, texts: texts };
  }).then(function (result) {
    return withOutbox(result, result.texts, gidOf(input));
  });
}

function editRide(db, input, now) {
  const checked = core.editErrors(input || {});
  if (checked.error) return Promise.resolve({ ok: false, field: checked.field, error: checked.error });
  const fields = checked.value;
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: false, error: gErr };
    const texts = freshTexts();
    const platform = await loadPlatformConfig(tx, now);
    const gate = addressGate(await tx.get("carpool_platform/mapbox"), platform);
    if (!platform.platformEnabled) return { ok: false, error: platform.maintenanceMessage || "JumpIn is temporarily paused for maintenance." };
    const config = await loadConfig(tx, now, p);
    const ride = await tx.get(p.ridePrivate(input.rideId));
    if (!ride || !assertSecret(input.secret, ride.driverTokenHash)) return { ok: false, error: GENERIC_LINK };
    if (ride.status !== "open" && ride.status !== "pending") return { ok: false, error: "This trip can no longer be edited." };
    if (ride.departAt <= now) return { ok: false, error: "This trip has already left." };
    const tz = ride.timeZone || input.timeZone || "UTC";
    const depart = core.departureError(fields.date, fields.time, tz, now, config.horizonDays);
    if (depart.error) return { ok: false, field: "time", error: depart.error };
    if (fields.seats > config.maxSeats) return { ok: false, field: "seats", error: "Choose seats from 1 to " + config.maxSeats + "." };
    const keys = arr(ride.activeReservationDocIds);
    const activeRiders = [];
    let bookedSeats = 0;
    for (let i = 0; i < keys.length; i++) {
      const reservation = await tx.get(keys[i]);
      if (!reservation || reservation.status !== "active") continue;
      bookedSeats += Number(reservation.seats) || 1;
      activeRiders.push({ docKey: keys[i], phoneE164: reservation.phoneE164, name: reservation.name || "", status: "active" });
    }
    if (fields.seats < bookedSeats) {
      return { ok: false, field: "seats", error: bookedSeats === 1 ? "1 seat is already reserved." : (bookedSeats + " seats are already reserved.") };
    }
    const nextFrom = fields.from != null ? fields.from : ride.from;
    const nextTo = fields.to != null ? fields.to : ride.to;
    const prevDuration = Number(ride.durationMinutes) || 60;
    const nextDuration = fields.durationMinutes != null ? fields.durationMinutes : prevDuration;
    const prevCost = Math.round((Number(ride.rideCost) || 0) * 100) / 100;
    const nextCost = fields.rideCost != null ? Math.round(Number(fields.rideCost) * 100) / 100 : prevCost;
    const routeChanged = nextFrom !== ride.from || nextTo !== ride.to;
    const timeChanged = depart.departAt !== ride.departAt;
    const seatsChanged = fields.seats !== ride.seatsTotal;
    const noteChanged = fields.note !== (ride.note || "");
    const vehicleChanged = fields.vehicle !== (ride.vehicle || "");
    const durationChanged = nextDuration !== prevDuration;
    const costChanged = nextCost !== prevCost;
    const pub = await tx.get(p.ridePublic(ride.rideId)) || core.publicRide(ride, [], []);
    const existingMeters = positiveMeters(ride.distanceMeters);
    const signedMeters = acceptedDistance(gate, nextFrom, nextTo, input && input.distanceProof, now);
    const nextMeters = routeChanged ? signedMeters : (signedMeters || existingMeters);
    const distanceChanged = nextMeters !== existingMeters;
    if (!routeChanged && !timeChanged && !seatsChanged && !noteChanged && !vehicleChanged && !durationChanged && !costChanged && !distanceChanged) return { ok: true, unchanged: true, ride: pub };
    const milesOnly = distanceChanged && !routeChanged && !timeChanged && !seatsChanged && !noteChanged && !vehicleChanged && !durationChanged && !costChanged;
    if (milesOnly) {
      if (nextMeters) {
        ride.distanceMeters = nextMeters;
        pub.distanceMeters = nextMeters;
      } else {
        delete ride.distanceMeters;
        delete pub.distanceMeters;
      }
      tx.set(p.ridePrivate(ride.rideId), ride);
      tx.set(p.ridePublic(ride.rideId), sealPublic(pub));
      return { ok: true, ride: pub, texts: texts };
    }
    const edits = Number(ride.editCount) || 0;
    if (edits >= 15) return { ok: false, error: "This trip reached the maximum number of edits (15)." };
    const changes = [];
    const smsParts = [];
    if (routeChanged) {
      changes.push("route -> " + nextFrom + " → " + nextTo);
      smsParts.push("Route " + nextFrom.slice(0, 40) + " → " + nextTo.slice(0, 40));
    }
    if (timeChanged) {
      const newWhen = core.formatWhen(depart.departAt, tz);
      changes.push("time -> " + newWhen);
      smsParts.push("Time " + newWhen);
    }
    if (seatsChanged) {
      changes.push("seats -> " + fields.seats);
      smsParts.push("Seats " + fields.seats);
    }
    if (durationChanged) {
      const durLabel = core.formatDuration(nextDuration);
      changes.push("duration -> " + durLabel);
      smsParts.push("Duration " + durLabel);
    }
    if (costChanged) {
      const costLabel = nextCost > 0 ? core.formatCost(nextCost) : "free";
      changes.push("cost -> " + costLabel);
      smsParts.push("Cost " + costLabel);
    }
    if (noteChanged) {
      changes.push(fields.note ? "note updated" : "note cleared");
      smsParts.push(fields.note ? "Note: " + fields.note.slice(0, 60) : "Note cleared");
    }
    if (vehicleChanged) {
      changes.push(fields.vehicle ? "car -> " + fields.vehicle : "car cleared");
      smsParts.push(fields.vehicle ? "Car " + fields.vehicle.slice(0, 40) : "Car cleared");
    }
    ride.from = nextFrom;
    ride.to = nextTo;
    ride.departAt = depart.departAt;
    ride.seatsTotal = fields.seats;
    ride.seatsLeft = fields.seats - bookedSeats;
    ride.note = fields.note;
    ride.vehicle = fields.vehicle;
    ride.durationMinutes = nextDuration;
    ride.rideCost = nextCost;
    if (nextMeters) ride.distanceMeters = nextMeters;
    else delete ride.distanceMeters;
    ride.editCount = edits + 1;
    ride.updatedAt = now;
    pub.from = ride.from;
    pub.to = ride.to;
    pub.departAt = ride.departAt;
    pub.seatsTotal = ride.seatsTotal;
    pub.seatsLeft = ride.seatsLeft;
    pub.note = ride.note;
    pub.vehicle = ride.vehicle;
    pub.durationMinutes = ride.durationMinutes;
    pub.rideCost = ride.rideCost;
    if (nextMeters) pub.distanceMeters = nextMeters;
    else delete pub.distanceMeters;
    pub.messages = arr(pub.messages).concat([core.systemMessage("Trip updated: " + changes.join(", ") + ".", now, arr(pub.messages).length + 1)]);
    pub.updatedAt = now;
    if (smsParts.length && activeRiders.length) {
      const routeTag = shortRoute(ride.from, ride.to);
      const rideLink = manageUrl("ride", ride.rideId, "", "", p.groupId);
      const body = "JumpIn update (" + routeTag + "): " + smsParts.join("; ") + ". " + rideLink;
      for (let i = 0; i < activeRiders.length; i++) {
        if (!canSendBoth(config, platform, now)) break;
        bumpSms(config, platform);
        queueText(texts, activeRiders[i].phoneE164, body, "CARPOOL_TRIP_UPDATED");
      }
    }
    notifyWaitlist(ride, config, platform, now, texts, p);
    tx.set(p.ridePrivate(ride.rideId), ride);
    tx.set(p.ridePublic(ride.rideId), sealPublic(pub));
    await rememberRide(tx, ride, activeRiders, p);
    saveConfig(tx, config, p, texts.length ? platform : null);
    return { ok: true, ride: pub, texts: texts };
  }).then(function (result) {
    return withOutbox(result, result.texts, gidOf(input));
  });
}

function cancelTrip(db, input, now) {
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: false, error: gErr };
    const texts = freshTexts();
    const platform = await loadPlatformConfig(tx, now);
    const config = await loadConfig(tx, now, p);
    const ride = await tx.get(p.ridePrivate(input.rideId));
    if (!ride || !assertSecret(input.secret, ride.driverTokenHash)) return { ok: false, error: GENERIC_LINK };
    if (completionDeadline(ride) <= now) return { ok: false, error: "This trip has already left." };
    if (ride.status !== "open" && ride.status !== "pending") {
      if (ride.status === "cancelled") return { ok: true, already: true };
      return { ok: false, error: GENERIC_LINK };
    }
    await releaseRide(tx, ride, now, texts, config, "Trip cancelled.", false, p, platform);
    return { ok: true, texts: texts };
  }).then(function (result) {
    return withOutbox(result, result.texts, gidOf(input));
  });
}

async function releaseRide(tx, ride, now, outbox, config, systemText, admin, p, platform) {
  const pub = await tx.get(p.ridePublic(ride.rideId)) || core.publicRide(ride, [], []);
  const keys = arr(ride.activeReservationDocIds);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const reservation = await tx.get(key);
    if (!reservation || reservation.status !== "active") continue;
    reservation.status = "cancelled";
    reservation.cancelledAt = now;
    const phone = await tx.get(p.phone(reservation.phoneE164)) || { activeReservations: 0 };
    phone.activeReservations = Math.max(0, core.activeReservations(phone) - 1);
    tx.set(p.phone(reservation.phoneE164), phone);
    tx.set(key, reservation);
    if (canSendBoth(config, platform, now)) {
      bumpSms(config, platform);
      const when = core.formatWhen(ride.departAt, ride.timeZone);
      const body = admin
        ? "JumpIn admin cancelled (" + shortRoute(ride.from, ride.to) + ", " + when + ")."
        : (ride.claimedFromRequest
          ? "JumpIn trip cancelled (" + shortRoute(ride.from, ride.to) + ", " + when + "). Post a new request if you still need a ride."
          : "JumpIn trip cancelled (" + shortRoute(ride.from, ride.to) + ", " + when + ").");
      queueText(outbox, reservation.phoneE164, body, "CARPOOL_TRIP_CANCELLED");
    }
  }
  const notifyOwnerPhone = ride.kind === "request" ? ride.requesterPhoneE164 : ride.driverPhoneE164;
  if (admin && notifyOwnerPhone && canSendBoth(config, platform, now)) {
    bumpSms(config, platform);
    const when = core.formatWhen(ride.departAt, ride.timeZone);
    queueText(outbox, notifyOwnerPhone, "JumpIn admin cancelled (" + shortRoute(ride.from, ride.to) + ", " + when + ").", "CARPOOL_TRIP_CANCELLED");
  }
  if (ride.outboundRideId) {
    const outRide = await tx.get(p.ridePrivate(ride.outboundRideId));
    if (outRide && outRide.returnRideId === ride.rideId) {
      outRide.returnRideId = "";
      tx.set(p.ridePrivate(outRide.rideId), outRide);
      const outPub = await tx.get(p.ridePublic(outRide.rideId));
      if (outPub) {
        outPub.returnRideId = "";
        tx.set(p.ridePublic(outRide.rideId), sealPublic(outPub));
      }
    }
  }
  ride.status = "cancelled";
  ride.cancelledAt = now;
  ride.seatsLeft = 0;
  pub.status = "cancelled";
  pub.seatsLeft = 0;
  pub.riders = [];
  pub.messages = arr(pub.messages).concat([core.systemMessage(systemText, now, arr(pub.messages).length + 1)]);
  pub.updatedAt = now;
  tx.set(p.ridePrivate(ride.rideId), ride);
  tx.set(p.ridePublic(ride.rideId), sealPublic(pub));
  await rememberRide(tx, ride, [], p);
  saveConfig(tx, config, p, outbox.length ? platform : null);
}

const MESSAGE_GRACE_MS = 60 * 60 * 1000;

function completionDeadline(ride) {
  const mins = Number(ride && ride.durationMinutes);
  const durationMs = Number.isFinite(mins) && mins > 0 ? mins * 60 * 1000 : 0;
  return Number((ride && ride.departAt) || 0) + durationMs + MESSAGE_GRACE_MS;
}

function postMessage(db, input, now) {
  const checked = core.messageError(input.text);
  if (checked.error) return Promise.resolve({ ok: false, error: checked.error });
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: false, error: gErr };
    const texts = freshTexts();
    const platform = await loadPlatformConfig(tx, now);
    const config = await loadConfig(tx, now, p);
    const ride = await tx.get(p.ridePrivate(input.rideId));
    if (!ride || ride.status !== "open" || completionDeadline(ride) <= now) return { ok: false, error: GENERIC_LINK };
    let authorName = "";
    let authorRole = "";
    const riderPhones = [];
    const keys = arr(ride.activeReservationDocIds);
    for (let i = 0; i < keys.length; i++) {
      const reservation = await tx.get(keys[i]);
      if (!reservation || reservation.status !== "active") continue;
      if (reservation.phoneE164) riderPhones.push(reservation.phoneE164);
      if (!authorRole && assertSecret(input.secret, reservation.tokenHash)) {
        authorName = reservation.name;
        authorRole = "rider";
      }
    }
    if (assertSecret(input.secret, ride.driverTokenHash)) {
      authorName = ride.driverName;
      authorRole = "driver";
    }
    if (!authorRole) return { ok: false, error: GENERIC_LINK };
    const pub = await tx.get(p.ridePublic(ride.rideId));
    if (!pub) return { ok: false, error: GENERIC_LINK };
    const messages = arr(pub.messages);
    if (messages.length >= config.maxMessagesPerRide) return { ok: false, error: "This trip thread is full." };
    messages.push({
      messageId: "msg_" + now + "_" + (messages.length + 1),
      kind: "user",
      authorName: authorName,
      authorRole: authorRole,
      text: checked.value,
      createdAt: now
    });
    pub.messages = messages;
    pub.updatedAt = now;
    const targets = authorRole === "driver" ? riderPhones : [ride.driverPhoneE164];
    const gPrefix = p.groupId !== "default" ? "g=" + encodeURIComponent(p.groupId) + "&" : "";
    const noteBody = "JumpIn (" + shortRoute(ride.from, ride.to) + ") " + authorName + ": " + checked.value + " https://waitlink.app/jumpin?" + gPrefix + "view=ride&ride=" + ride.rideId;
    for (let i = 0; i < targets.length; i++) {
      if (targets[i] && canSendBoth(config, platform, now)) {
        bumpSms(config, platform);
        queueText(texts, targets[i], noteBody, "CARPOOL_MESSAGE");
      }
    }
    tx.set(p.ridePublic(ride.rideId), sealPublic(pub));
    saveConfig(tx, config, p, texts.length ? platform : null);
    return { ok: true, texts: texts };
  }).then(function (result) {
    return withOutbox(result, result.texts, gidOf(input));
  });
}

function ackRider(db, input, now) {
  const body = input || {};
  const clock = now || Date.now();
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(body));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: false, error: gErr };
    const config = await loadConfig(tx, clock, p);
    const ride = await tx.get(p.ridePrivate(body.rideId));
    if (!ride || !assertSecret(body.secret, ride.driverTokenHash)) return { ok: false, error: GENERIC_LINK };
    const pub = await tx.get(p.ridePublic(ride.rideId));
    if (!pub) return { ok: false, error: GENERIC_LINK };
    let found = false;
    let nextSeen = 0;
    pub.riders = arr(pub.riders).map(function (row) {
      if (row.reservationId === body.reservationId && row.status === "active") {
        found = true;
        nextSeen = body.seen === false ? 0 : clock;
        return Object.assign({}, row, { driverSeenAt: nextSeen });
      }
      return row;
    });
    if (!found) return { ok: false, error: GENERIC_LINK };
    pub.updatedAt = clock;
    tx.set(p.ridePublic(ride.rideId), sealPublic(pub));
    return { ok: true, driverSeenAt: nextSeen };
  });
}

function sendManageLink(db, input, now, rng) {
  const phone = core.normalizePhone(input.phone);
  if (!phone.ok) return Promise.resolve({ ok: false, field: "phone", error: phone.error, phrase: core.recoveryPhrase() });
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: true, phrase: core.recoveryPhrase() };
    const texts = freshTexts();
    const platform = await loadPlatformConfig(tx, now);
    const config = await loadConfig(tx, now, p);
    const limitId = p.limit(core.phoneHash16(input.ip || "unknown") + "_" + core.utcDay(now) + "T" + new Date(now).getUTCHours());
    const limit = await tx.get(limitId) || { recoveryCalls: 0, expiresAt: now + core.DAY_MS };
    if (limit.recoveryCalls >= 10) return { ok: true, phrase: core.recoveryPhrase() };
    limit.recoveryCalls += 1;
    limit.expiresAt = limit.expiresAt || now + core.DAY_MS;
    tx.set(limitId, limit);
    const limitIndex = await tx.get(p.limitIndex) || { keys: [] };
    if (limitIndex.keys.indexOf(limitId) === -1) limitIndex.keys.push(limitId);
    tx.set(p.limitIndex, limitIndex);
    const ride = await tx.get(p.ridePrivate(input.rideId));
    if (!ride || (ride.status !== "open" && ride.status !== "pending") || completionDeadline(ride) <= now) return { ok: true, phrase: core.recoveryPhrase() };
    let target = null;
    let kind = "";
    if (ride.kind === "request") {
      if (input.role === "rider" && ride.requesterPhoneE164 === phone.e164) {
        target = ride;
        kind = "request";
      }
    } else if (input.role === "driver" && ride.driverPhoneE164 === phone.e164) {
      target = ride;
      kind = "trip";
    } else if (input.role === "rider") {
      const reservation = await tx.get(p.reservation(ride.rideId, phone.e164));
      if (reservation && reservation.status === "active") {
        target = reservation;
        kind = "seat";
      }
    }
    if (!target) return { ok: true, phrase: core.recoveryPhrase() };
    if (target.smsSent >= config.maxSmsPerRecord) return { ok: true, phrase: core.recoveryPhrase(), limitReached: true, smsLimit: config.maxSmsPerRecord };
    if (target.tokenIssuedAt && now - target.tokenIssuedAt < config.resendCooldownSec * 1000 && target.smsSent > 0) {
      return { ok: true, phrase: core.recoveryPhrase() };
    }
    if (!canSendBoth(config, platform, now)) return { ok: true, phrase: core.recoveryPhrase() };
    const secret = core.randomSecret(rng);
    const hashed = core.hashSecret(secret);
    if (kind === "trip") target.driverTokenHash = hashed;
    else if (kind === "request") target.requesterSecretHash = core.sha256Hex(secret);
    else target.tokenHash = hashed;
    target.tokenIssuedAt = now;
    target.smsSent = (target.smsSent || 0) + 1;
    target.idempotencySecret = "";
    bumpSms(config, platform);
    const linkBody = kind === "request"
      ? "JumpIn request (" + shortRoute(ride.from, ride.to) + "): " + manageUrl("seat", ride.requesterReservationId, secret, ride.rideId, p.groupId)
      : "JumpIn " + (kind === "trip" ? "driver" : "seat") + " link (" + shortRoute(ride.from, ride.to) + "): " + manageUrl(kind, kind === "trip" ? ride.rideId : target.reservationId, secret, ride.rideId, p.groupId);
    queueText(texts, phone.e164, linkBody, "CARPOOL_DRIVER_LINK");
    if (kind === "trip" || kind === "request") tx.set(p.ridePrivate(ride.rideId), target);
    else tx.set(p.reservation(ride.rideId, phone.e164), target);
    saveConfig(tx, config, p, platform);
    return { ok: true, phrase: core.recoveryPhrase(), textQueued: true, texts: texts };
  }).then(function (result) {
    return withOutbox(result, result.texts, gidOf(input));
  });
}

function manageUrl(kind, id, secret, rideId, groupId) {
  const gPrefix = groupId && groupId !== "default" ? "g=" + encodeURIComponent(groupId) + "&" : "";
  if (kind === "trip") return "https://waitlink.app/jumpin?" + gPrefix + "view=trip&ride=" + id + "&k=" + secret;
  if (kind === "ride") return "https://waitlink.app/jumpin?" + gPrefix + "view=ride&ride=" + id;
  return "https://waitlink.app/jumpin?" + gPrefix + "view=seat&r=" + id + "&k=" + secret + "&ride=" + rideId;
}

function isSuperAdminEmail(email, platform) {
  const clean = core.cleanEmail(email);
  if (!clean) return false;
  if (clean === SUPERADMIN_EMAIL) return true;
  return !!(platform && Array.isArray(platform.superAdminEmails) && platform.superAdminEmails.indexOf(clean) !== -1);
}

function requireAdmin(email, config, platform) {
  const clean = core.cleanEmail(email);
  if (!clean) return false;
  if (isSuperAdminEmail(clean, platform)) return true;
  return !!(config && Array.isArray(config.adminEmails) && config.adminEmails.indexOf(clean) !== -1);
}

function reviewRide(db, email, input, now) {
  if (!core.cleanEmail(email)) return Promise.resolve({ ok: false, error: "This page is not available." });
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const texts = freshTexts();
    const platform = await loadPlatformConfig(tx, now);
    const config = await loadConfig(tx, now, p);
    if (!requireAdmin(email, config, platform)) return { ok: false, error: "This page is not available." };
    const ride = await tx.get(p.ridePrivate(input.rideId));
    if (!ride || ride.status !== "pending") return { ok: true, already: true, texts: texts };
    const pub = await tx.get(p.ridePublic(ride.rideId));
    if (!pub) return { ok: false, error: "This ride is not available." };
    const ownerPhone = ride.kind === "request" ? ride.requesterPhoneE164 : ride.driverPhoneE164;
    const noun = ride.kind === "request" ? "request" : "trip";
    if (input.decision === "approve") {
      ride.status = "open";
      pub.status = "open";
      pub.updatedAt = now;
      if (ownerPhone && canSendBoth(config, platform, now)) {
        bumpSms(config, platform);
        const gPrefix = p.groupId !== "default" ? "g=" + encodeURIComponent(p.groupId) + "&" : "";
        queueText(texts, ownerPhone, "JumpIn " + noun + " on the board (" + shortRoute(ride.from, ride.to) + "). Share: https://waitlink.app/jumpin?" + gPrefix + "view=ride&ride=" + ride.rideId, "CARPOOL_DRIVER_LINK");
      }
    } else if (input.decision === "decline") {
      ride.status = "rejected";
      pub.status = "rejected";
      pub.updatedAt = now;
      if (ownerPhone && canSendBoth(config, platform, now)) {
        bumpSms(config, platform);
        queueText(texts, ownerPhone, "JumpIn " + noun + " not approved (" + shortRoute(ride.from, ride.to) + ").", "CARPOOL_DRIVER_LINK");
      }
    } else return { ok: false, error: "Enter a decision." };
    tx.set(p.ridePrivate(ride.rideId), ride);
    tx.set(p.ridePublic(ride.rideId), sealPublic(pub));
    await rememberRide(tx, ride, [], p);
    saveConfig(tx, config, p, texts.length ? platform : null);
    return { ok: true, texts: texts };
  }).then(function (result) {
    return withOutbox(result, result.texts, gidOf(input));
  });
}

function adminCancelTrip(db, email, rideId, now, groupId) {
  if (!core.cleanEmail(email)) return Promise.resolve({ ok: false, error: "This page is not available." });
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf({ groupId: groupId }));
    const texts = freshTexts();
    const platform = await loadPlatformConfig(tx, now);
    const config = await loadConfig(tx, now, p);
    if (!requireAdmin(email, config, platform)) return { ok: false, error: "This page is not available." };
    const ride = await tx.get(p.ridePrivate(rideId));
    if (!ride) return { ok: false, error: "This ride is not available." };
    if (ride.status === "cancelled") return { ok: true, already: true, texts: texts };
    if (ride.status !== "open" && ride.status !== "pending") return { ok: false, error: "This trip can no longer be cancelled." };
    await releaseRide(tx, ride, now, texts, config, "Trip cancelled.", true, p, platform);
    return { ok: true, texts: texts };
  }).then(function (result) {
    return withOutbox(result, result.texts, gidOf({ groupId: groupId }));
  });
}

function setPosting(db, email, input, now) {
  if (!core.cleanEmail(email)) return Promise.resolve({ ok: false, error: "This page is not available." });
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const platform = await loadPlatformConfig(tx, now || Date.now());
    const config = await loadConfig(tx, now || Date.now(), p);
    if (!requireAdmin(email, config, platform)) return { ok: false, error: "This page is not available." };
    if (input.phoneHash && input.blocked === false) {
      const index = await tx.get(p.blockIndex) || { blocks: [] };
      index.blocks = arr(index.blocks).filter(function (row) { return row.phoneHash !== input.phoneHash; });
      tx.del(p.block(input.phoneHash));
      tx.set(p.blockIndex, index);
      return { ok: true };
    }
    let e164 = "";
    let name = "";
    if (input.rideId) {
      const ride = await tx.get(p.ridePrivate(input.rideId));
      if (!ride) return { ok: false, error: "This ride is not available." };
      e164 = ride.driverPhoneE164 || (ride.kind === "request" ? ride.requesterPhoneE164 : "");
      name = ride.driverName || (ride.kind === "request" ? ride.requesterName : "");
    } else {
      const phone = core.normalizePhone(input.phone);
      if (!phone.ok) return { ok: false, error: phone.error };
      e164 = phone.e164;
      name = core.collapse(input.name || "");
    }
    const hash = core.phoneHash16(e164);
    const key = p.block(hash);
    const index = await tx.get(p.blockIndex) || { blocks: [] };
    index.blocks = arr(index.blocks).filter(function (row) { return row.phoneHash !== hash; });
    if (input.blocked) {
      const entry = { phoneHash: hash, driverName: name, phoneLast4: core.last4(e164), blockedAt: now };
      tx.set(key, entry);
      index.blocks.push(entry);
    } else tx.del(key);
    tx.set(p.blockIndex, index);
    return { ok: true, phoneLast4: core.last4(e164) };
  });
}

function listAdmin(db, email, now, groupId) {
  if (!core.cleanEmail(email)) return Promise.resolve({ ok: false, error: "This page is not available." });
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf({ groupId: groupId }));
    const platform = await loadPlatformConfig(tx, now || Date.now());
    const config = await loadConfig(tx, now || Date.now(), p);
    if (!requireAdmin(email, config, platform)) return { ok: false, error: "This page is not available." };
    const meta = p.groupId === "default" ? null : await tx.get(p.groupMeta);
    const pack = await tx.get(p.broadcastIndex) || { rides: [], audience: [] };
    const blocks = await tx.get(p.blockIndex) || { blocks: [] };
    const memberPack = await tx.get(p.memberIndex) || { members: [] };
    const clock = now || Date.now();
    const allRides = arr(pack.rides);
    const pubs = {};
    for (let i = 0; i < allRides.length; i++) {
      pubs[allRides[i].rideId] = await tx.get(p.ridePublic(allRides[i].rideId));
    }
    function card(ride) {
      const pub = pubs[ride.rideId] || {};
      const riders = arr(ride.riders).filter(function (r) { return r.status === "active"; }).map(function (r) {
        return {
          name: r.name || "Passenger",
          phoneLast4: core.last4(r.phoneE164),
          status: "active"
        };
      });
      return {
        rideId: ride.rideId,
        kind: ride.kind || "offer",
        status: ride.status,
        departAt: ride.departAt,
        driverName: ride.driverName || "",
        requesterName: ride.requesterName || "",
        seatsRequested: Number(ride.seatsRequested) || 0,
        phoneLast4: ride.phoneLast4 || core.last4(ride.driverPhoneE164 || ride.requesterPhoneE164),
        from: ride.from || "",
        to: ride.to || "",
        note: ride.note || "",
        seatsLeft: ride.seatsLeft,
        timeZone: ride.timeZone || "UTC",
        riders: riders,
        messages: arr(pub.messages)
      };
    }
    const safeConfig = p.groupId === "default" ? config : Object.assign({}, config, {
      adminEmails: arr(config.adminEmails).filter(function (em) {
        return !isSuperAdminEmail(em, platform) || (meta && core.cleanEmail(meta.contactEmail) === em);
      })
    });
    return {
      ok: true,
      groupId: p.groupId,
      group: meta,
      config: safeConfig,
      pending: allRides.filter(function (ride) { return ride.status === "pending"; }).map(card),
      upcoming: allRides.filter(function (ride) { return ride.status === "open" && ride.departAt > clock; }).map(card),
      past: allRides.filter(function (ride) { return ride.status === "completed" || (ride.status === "open" && ride.departAt <= clock); }).map(card),
      cancelled: allRides.filter(function (ride) { return ride.status === "cancelled" || ride.status === "rejected"; }).map(card),
      blocked: arr(blocks.blocks).map(function (entry) {
        return { driverName: entry.driverName, phoneLast4: entry.phoneLast4, phoneHash: entry.phoneHash, blockedAt: entry.blockedAt };
      }),
      members: arr(memberPack.members),
      audienceCount: arr(pack.audience).length
    };
  });
}

function broadcastPlan(records, scope, rideId, now) {
  const chosen = [];
  const seen = {};
  function add(e164, optOut) {
    if (!e164 || optOut || seen[e164]) return;
    seen[e164] = true;
    chosen.push(e164);
  }
  if (scope === "all") {
    records.audience.forEach(function (row) { add(row.phoneE164, row.smsOptOut === true); });
    return chosen;
  }
  records.rides.forEach(function (ride) {
    const upcoming = ride.status === "open" && ride.departAt > now;
    const thisTrip = scope === "trip" && ride.rideId === rideId && (ride.status === "open" || ride.status === "pending");
    if (scope === "upcoming" && !upcoming) return;
    if (scope === "trip" && !thisTrip) return;
    if (scope !== "upcoming" && scope !== "trip") return;
    add(ride.driverPhoneE164, optedOut(records, ride.driverPhoneE164));
    arr(ride.riders).forEach(function (rider) {
      if (rider.status === "active") add(rider.phoneE164, optedOut(records, rider.phoneE164));
    });
  });
  return chosen;
}

function optedOut(records, e164) {
  const row = arr(records.audience).filter(function (item) { return item.phoneE164 === e164; })[0];
  return row ? row.smsOptOut === true : false;
}

function broadcast(db, email, input, now) {
  if (!core.cleanEmail(email)) return Promise.resolve({ ok: false, error: "This page is not available." });
  const text = core.announceError(input.text);
  if (text.error) return Promise.resolve({ ok: false, error: text.error });
  const scope = input.scope;
  if (scope !== "all" && scope !== "upcoming" && scope !== "trip") return Promise.resolve({ ok: false, error: "Choose who receives the text." });
  if (scope === "trip" && !input.rideId) return Promise.resolve({ ok: false, error: "Choose a trip." });
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const platform = await loadPlatformConfig(tx, now);
    const config = await loadConfig(tx, now, p);
    if (!requireAdmin(email, config, platform)) return { ok: false, error: "This page is not available." };
    const pack = await tx.get(p.broadcastIndex) || { rides: [], audience: [] };
    if ((scope === "upcoming" || scope === "all") && platform.broadcastSmsEnabled === false) {
      return { ok: false, error: "Broadcast SMS is disabled by platform settings." };
    }
    const phones = broadcastPlan(pack, scope, input.rideId, now);
    const left = Math.min(core.smsBudget(config, now).left, Math.max(0, platform.platformDailySmsCap - platform.dailySmsSent));
    if (!input.confirm) return { ok: true, count: phones.length, left: left, confirm: false };
    if (phones.length > left) return { ok: false, error: "This would text " + phones.length + " people and " + left + " texts are left today.", count: phones.length, left: left };
    phones.forEach(function () {
      bumpSms(config, platform);
    });
    saveConfig(tx, config, p, phones.length ? platform : null);
    return { ok: true, count: phones.length, phones: phones, body: "JumpIn: " + text.value, groupId: p.groupId };
  }).then(function (result) {
    if (result.phones) {
      const gid = result.groupId || "default";
      result.outbox = result.phones.map(function (e164) {
        return { to: e164, body: result.body, triggerType: "CARPOOL_BROADCAST", shopSlug: "jumpin", groupId: gid };
      });
      delete result.phones;
      delete result.groupId;
    } else result.outbox = [];
    return result;
  });
}

async function completeDueGroup(tx, p, now, texts, platform) {
  const config = await loadConfig(tx, now, p);
  const index = await tx.get(p.broadcastIndex) || { rides: [], audience: [] };
  const rides = arr(index.rides);
  const due = [];
  const phoneMap = {};
  for (let i = 0; i < rides.length; i++) {
    const row = rides[i];
    const ride = await tx.get(p.ridePrivate(row.rideId));
    if (!ride) continue;
    if ((ride.status === "open" || ride.status === "pending") && completionDeadline(ride) <= now) {
      const pub = await tx.get(p.ridePublic(ride.rideId));
      const riderPhones = [];
      const keys = arr(ride.activeReservationDocIds);
      for (let k = 0; k < keys.length; k++) {
        const res = await tx.get(keys[k]);
        if (res && res.status === "active" && res.phoneE164) {
          if (riderPhones.indexOf(res.phoneE164) === -1) riderPhones.push(res.phoneE164);
          if (ride.status === "open") {
            if (!phoneMap[res.phoneE164]) phoneMap[res.phoneE164] = await tx.get(p.phone(res.phoneE164)) || { activeReservations: 0 };
            phoneMap[res.phoneE164].activeReservations = Math.max(0, core.activeReservations(phoneMap[res.phoneE164]) - 1);
          }
        }
      }
      const hasRiders = ride.status === "open" && riderPhones.length > 0;
      if (hasRiders && ride.driverPhoneE164 && !phoneMap[ride.driverPhoneE164]) {
        phoneMap[ride.driverPhoneE164] = await tx.get(p.phone(ride.driverPhoneE164)) || { activeReservations: 0 };
      }
      const phones = [];
      if (hasRiders && !ride.thankYouSentAt && config.enabled && config.postRideThankYouSms && config.supportNote) {
        if (ride.driverPhoneE164 && phones.indexOf(ride.driverPhoneE164) === -1) phones.push(ride.driverPhoneE164);
        riderPhones.forEach(function (ph) { if (phones.indexOf(ph) === -1) phones.push(ph); });
      }
      due.push({ row: row, ride: ride, pub: pub, phones: phones, hasRiders: hasRiders });
    }
  }
  let groupSent = 0;
  due.forEach(function (item) {
    if (item.hasRiders) {
      item.ride.status = "completed";
      item.ride.completedAt = now;
      item.row.status = "completed";
      if (item.ride.driverPhoneE164 && phoneMap[item.ride.driverPhoneE164]) {
        phoneMap[item.ride.driverPhoneE164].completedTrips = (Number(phoneMap[item.ride.driverPhoneE164].completedTrips) || 0) + 1;
        phoneMap[item.ride.driverPhoneE164].updatedAt = now;
      }
    } else {
      item.ride.status = "cancelled";
      item.ride.cancelledAt = now;
      item.ride.seatsLeft = 0;
      item.row.status = "cancelled";
    }
    if (item.phones.length) {
      item.ride.thankYouSentAt = now;
      const body = "JumpIn ride done (" + shortRoute(item.ride.from, item.ride.to) + "). Free tool - chip in $1-$2: " + config.supportNote;
      item.phones.forEach(function (ph) {
        if (canSendBoth(config, platform, now)) {
          bumpSms(config, platform);
          groupSent += 1;
          queueText(texts, ph, body, "CARPOOL_THANKYOU", p.groupId);
        }
      });
    }
    if (item.pub) {
      item.pub.status = item.hasRiders ? "completed" : "cancelled";
      if (!item.hasRiders) {
        item.pub.seatsLeft = 0;
        const expireMsg = item.ride.kind === "request" ? "Request expired — no driver offered a ride." : "Trip cancelled — no passengers joined.";
        item.pub.messages = arr(item.pub.messages).concat([core.systemMessage(expireMsg, now, arr(item.pub.messages).length + 1)]);
      }
      item.pub.updatedAt = now;
      tx.set(p.ridePublic(item.ride.rideId), sealPublic(item.pub));
    }
    tx.set(p.ridePrivate(item.ride.rideId), item.ride);
  });
  Object.keys(phoneMap).forEach(function (ph) {
    tx.set(p.phone(ph), phoneMap[ph]);
  });
  if (groupSent) saveConfig(tx, config, p, platform);
  if (due.length) tx.set(p.broadcastIndex, index);
  return due.length;
}

function completeDue(db, now, groupId) {
  const clock = now || Date.now();
  return db.runTransaction(async function (tx) {
    const texts = freshTexts();
    const platform = await loadPlatformConfig(tx, clock);
    if (!groupId) {
      if (!platform.completeTripsEnabled) return { ok: true, completed: 0, skipped: "disabled", texts: texts };
      const minMs = platform.completeTripsIntervalMinutes * 60000 - 30000;
      if (platform.lastCompleteRunAt && clock - platform.lastCompleteRunAt < minMs) {
        return { ok: true, completed: 0, skipped: "interval", texts: texts };
      }
      platform.lastCompleteRunAt = clock;
    }
    let total = 0;
    if (groupId) {
      total += await completeDueGroup(tx, pathsFor(gidOf({ groupId: groupId })), clock, texts, platform);
    } else {
      total += await completeDueGroup(tx, pathsFor("default"), clock, texts, platform);
      const gi = await tx.get("carpool_platform/groups_index") || { groups: [] };
      const groups = arr(gi.groups);
      for (let i = 0; i < groups.length; i++) {
        if (groups[i] && groups[i].groupId && groups[i].status === "active") {
          total += await completeDueGroup(tx, pathsFor(groups[i].groupId), clock, texts, platform);
        }
      }
      tx.set("carpool_platform/config", platform);
    }
    return { ok: true, completed: total, texts: texts };
  }).then(function (result) {
    return withOutbox(result, result.texts, groupId ? gidOf({ groupId: groupId }) : undefined);
  });
}

async function retainTripsGroup(tx, p, now) {
  const index = await tx.get(p.broadcastIndex) || { rides: [], audience: [] };
  const kept = [];
  const rides = arr(index.rides);
  for (let i = 0; i < rides.length; i++) {
    const row = rides[i];
    const ride = await tx.get(p.ridePrivate(row.rideId));
    const pub = await tx.get(p.ridePublic(row.rideId));
    const endedAt = ride ? (ride.completedAt || ride.cancelledAt || 0) : 0;
    const ended = ride && (ride.status === "completed" || ride.status === "cancelled" || ride.status === "rejected");
    if (ride && ended && endedAt && now - endedAt >= 7 * core.DAY_MS) {
      const keys = arr(ride.activeReservationDocIds);
      for (let k = 0; k < keys.length; k++) tx.del(keys[k]);
      tx.del(p.ridePrivate(row.rideId));
      tx.set(p.ridePublic(row.rideId), { rideId: row.rideId, status: "missing", purgedAt: now, departAt: row.departAt });
      kept.push({ rideId: row.rideId, status: "missing", purgedAt: now, departAt: row.departAt });
      continue;
    }
    if (!ride && pub && pub.purgedAt && now - pub.purgedAt >= 30 * core.DAY_MS) {
      tx.del(p.ridePublic(row.rideId));
      continue;
    }
    kept.push(row);
  }
  index.rides = kept;
  tx.set(p.broadcastIndex, index);
  const limits = await tx.get(p.limitIndex) || { keys: [] };
  const live = [];
  for (let i = 0; i < arr(limits.keys).length; i++) {
    const doc = await tx.get(limits.keys[i]);
    if (!doc || (doc.expiresAt && doc.expiresAt <= now)) tx.del(limits.keys[i]);
    else live.push(limits.keys[i]);
  }
  tx.set(p.limitIndex, { keys: live });
  return { kept: kept.length, audience: arr(index.audience).length };
}

function retainTrips(db, now, groupId) {
  const clock = now || Date.now();
  return db.runTransaction(async function (tx) {
    const platform = await loadPlatformConfig(tx, clock);
    if (!groupId) {
      if (!platform.retainTripsEnabled) return { ok: true, kept: 0, audience: 0, skipped: "disabled" };
      const minMs = platform.retainTripsIntervalHours * 3600000 - 5 * 60000;
      if (platform.lastRetainRunAt && clock - platform.lastRetainRunAt < minMs) {
        return { ok: true, kept: 0, audience: 0, skipped: "interval" };
      }
      platform.lastRetainRunAt = clock;
    }
    const def = await retainTripsGroup(tx, pathsFor(groupId ? gidOf({ groupId: groupId }) : "default"), clock);
    if (!groupId) {
      const gi = await tx.get("carpool_platform/groups_index") || { groups: [] };
      const groups = arr(gi.groups);
      for (let i = 0; i < groups.length; i++) {
        if (groups[i] && groups[i].groupId) await retainTripsGroup(tx, pathsFor(groups[i].groupId), clock);
      }
      tx.set("carpool_platform/config", platform);
    }
    return { ok: true, kept: def.kept, audience: def.audience };
  });
}

function markOptOut(db, phone, now, groupId) {
  const parsed = core.normalizePhone(phone);
  if (!parsed.ok) return Promise.resolve({ ok: false, error: parsed.error });
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf({ groupId: groupId }));
    const key = p.audience(core.phoneHash16(parsed.e164));
    const prev = await tx.get(key) || { roles: [], displayName: "", phoneLast4: core.last4(parsed.e164) };
    prev.phoneE164 = parsed.e164;
    prev.smsOptOut = true;
    prev.updatedAt = now;
    tx.set(key, prev);
    await rememberAudience(tx, parsed.e164, true, p);
    return { ok: true };
  });
}

function setMembers(db, email, input, now) {
  if (!core.cleanEmail(email)) return Promise.resolve({ ok: false, error: "This page is not available." });
  const body = input || {};
  const clock = now || Date.now();
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(body));
    const platform = await loadPlatformConfig(tx, clock);
    const config = await loadConfig(tx, clock, p);
    if (!requireAdmin(email, config, platform)) return { ok: false, error: "This page is not available." };
    const pack = await tx.get(p.memberIndex) || { members: [] };
    let list = arr(pack.members).slice();
    if (body.removePhoneHash) {
      list = list.filter(function (m) { return m.phoneHash !== body.removePhoneHash; });
      tx.set(p.memberIndex, { members: list });
      return { ok: true, count: list.length };
    }
    if (body.editPhoneHash) {
      const existing = list.find(function (m) { return m.phoneHash === body.editPhoneHash; });
      if (!existing) return { ok: false, error: "Member not found." };
      const nextName = String(body.name || "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim().slice(0, 40) || "Member";
      const rawPhone = body.phone != null ? String(body.phone).trim() : "";
      let nextHash = existing.phoneHash;
      let nextLast4 = existing.phoneLast4 || "";
      let nextE164 = existing.phoneE164 || "";
      if (rawPhone) {
        const parsed = core.normalizePhone(rawPhone);
        if (!parsed.ok) return { ok: false, error: parsed.error };
        nextHash = core.phoneHash16(parsed.e164);
        nextLast4 = core.last4(parsed.e164);
        nextE164 = parsed.e164;
      }
      const updated = {
        phoneHash: nextHash,
        phoneLast4: nextLast4,
        phoneE164: nextE164,
        name: nextName,
        email: body.email !== undefined ? core.cleanEmail(body.email) : (existing.email || ""),
        isAdmin: body.isAdmin !== undefined ? (body.isAdmin === true || body.isAdmin === "true") : !!existing.isAdmin,
        addedAt: existing.addedAt || clock
      };
      list = list.filter(function (m) { return m.phoneHash !== body.editPhoneHash && m.phoneHash !== nextHash; });
      list.push(updated);
      tx.set(p.memberIndex, { members: list });
      return { ok: true, count: list.length };
    }
    const lines = body.bulk ? String(body.bulk).split(/\r?\n|;/).map(function (l) { return l.trim(); }).filter(Boolean) : [String(body.name || "") + "," + String(body.phone || "")];
    let added = 0;
    let skipped = 0;
    for (let i = 0; i < lines.length; i++) {
      const parts = lines[i].split(",");
      const rawPhone = parts.length > 1 ? parts.slice(1).join(",") : parts[0];
      const rawName = parts.length > 1 ? parts[0] : "";
      const parsed = core.normalizePhone(rawPhone);
      if (!parsed.ok) {
        if (!body.bulk) return { ok: false, error: parsed.error };
        skipped += 1;
        continue;
      }
      const hash = core.phoneHash16(parsed.e164);
      const entry = {
        phoneHash: hash,
        phoneLast4: core.last4(parsed.e164),
        phoneE164: parsed.e164,
        name: rawName.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim().slice(0, 40) || "Member",
        email: !body.bulk && body.email ? core.cleanEmail(body.email) : "",
        isAdmin: !body.bulk && (body.isAdmin === true || body.isAdmin === "true"),
        addedAt: clock
      };
      list = list.filter(function (m) { return m.phoneHash !== hash; });
      list.push(entry);
      added += 1;
    }
    tx.set(p.memberIndex, { members: list });
    return { ok: true, added: added, skipped: skipped, count: list.length };
  });
}

function saveAdminConfig(db, email, input, now) {
  const cleanEmail = core.cleanEmail(email);
  if (!cleanEmail) return Promise.resolve({ ok: false, error: "This page is not available." });
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const platform = await loadPlatformConfig(tx, now || Date.now());
    const prev = await loadConfig(tx, now || Date.now(), p);
    if (!requireAdmin(cleanEmail, prev, platform)) return { ok: false, error: "This page is not available." };
    const next = core.clampConfig(input, { groupId: p.groupId });
    if (p.groupId !== "default" && !next.adminEmails.length) next.adminEmails = prev.adminEmails.length ? prev.adminEmails : [cleanEmail];
    if (!isSuperAdminEmail(cleanEmail, platform) && p.groupId !== "default") {
      if (next.dailySmsCap > prev.dailySmsCap) next.dailySmsCap = prev.dailySmsCap;
      next.supportNote = prev.supportNote || platform.platformSupportNote;
    }
    next.dailySmsSent = prev.dailySmsSent;
    next.dailySmsDay = prev.dailySmsDay;
    saveConfig(tx, next, p);
    if (p.groupId !== "default") {
      const meta = await tx.get(p.groupMeta);
      if (meta) {
        const nextName = core.collapse(core.stripTags(input && input.groupName ? input.groupName : meta.name)).slice(0, 50) || meta.name;
        meta.name = nextName;
        meta.contactEmail = next.contactEmail;
        meta.supportNote = next.supportNote;
        meta.enabled = next.enabled;
        meta.maxSeats = next.maxSeats;
        meta.horizonDays = next.horizonDays;
        meta.updatedAt = now || Date.now();
        tx.set(p.groupMeta, meta);
        const gi = await tx.get("carpool_platform/groups_index") || { groups: [] };
        gi.groups = arr(gi.groups).map(function (g) {
          if (g.groupId !== p.groupId) return g;
          return Object.assign({}, g, { name: nextName, supportNote: next.supportNote, enabled: next.enabled, adminEmails: next.adminEmails, contactEmail: next.contactEmail, dailySmsCap: next.dailySmsCap });
        });
        tx.set("carpool_platform/groups_index", gi);
      }
    }
    return { ok: true, config: next };
  });
}

function purgeData(db, email, input, now) {
  if (!core.cleanEmail(email)) return Promise.resolve({ ok: false, error: "This page is not available." });
  const body = input || {};
  const scope = body.scope;
  if (scope !== "past" && scope !== "trips" && scope !== "audience" && scope !== "all") {
    return Promise.resolve({ ok: false, error: "Choose what to clean up." });
  }
  const clock = now || Date.now();
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(body));
    const platform = await loadPlatformConfig(tx, clock);
    const config = await loadConfig(tx, clock, p);
    if (!requireAdmin(email, config, platform)) return { ok: false, error: "This page is not available." };
    const pack = await tx.get(p.broadcastIndex) || { rides: [], audience: [] };
    const limits = await tx.get(p.limitIndex) || { keys: [] };
    const blocks = await tx.get(p.blockIndex) || { blocks: [] };
    const members = await tx.get(p.memberIndex) || { members: [] };
    const allRides = arr(pack.rides);
    const isPastOrClosed = function (r) {
      return r.status === "completed" || r.status === "cancelled" || r.status === "rejected" || (r.status === "open" && r.departAt + MESSAGE_GRACE_MS <= clock);
    };
    const targetRides = scope === "past" ? allRides.filter(isPastOrClosed) : (scope === "trips" || scope === "all" ? allRides : []);
    const resKeys = [];
    for (let i = 0; i < targetRides.length; i++) {
      const priv = await tx.get(p.ridePrivate(targetRides[i].rideId));
      if (priv) arr(priv.activeReservationDocIds).forEach(function (k) { resKeys.push(k); });
    }
    const counts = {
      rides: targetRides.length,
      reservations: resKeys.length,
      audience: (scope === "audience" || scope === "all") ? arr(pack.audience).length : 0,
      blocks: scope === "all" ? arr(blocks.blocks).length : 0,
      members: scope === "all" ? arr(members.members).length : 0
    };
    if (!body.confirm) return { ok: true, confirm: false, scope: scope, counts: counts };
    targetRides.forEach(function (r) {
      tx.del(p.ridePrivate(r.rideId));
      tx.del(p.ridePublic(r.rideId));
    });
    if (scope === "trips" || scope === "past") {
      const resDocs = [];
      for (let i = 0; i < resKeys.length; i++) {
        const rd = await tx.get(resKeys[i]);
        if (rd && rd.status === "active" && rd.phoneE164) resDocs.push(rd);
      }
      for (let i = 0; i < resDocs.length; i++) {
        const rp = await tx.get(p.phone(resDocs[i].phoneE164)) || { activeReservations: 0 };
        rp.activeReservations = Math.max(0, core.activeReservations(rp) - 1);
        tx.set(p.phone(resDocs[i].phoneE164), rp);
      }
    }
    resKeys.forEach(function (k) { tx.del(k); });
    if (scope === "past") {
      const dropIds = targetRides.map(function (r) { return r.rideId; });
      tx.set(p.broadcastIndex, {
        rides: allRides.filter(function (r) { return dropIds.indexOf(r.rideId) === -1; }),
        audience: arr(pack.audience)
      });
    } else if (scope === "trips") {
      arr(limits.keys).forEach(function (k) { tx.del(k); });
      tx.set(p.limitIndex, { keys: [] });
      tx.set(p.broadcastIndex, { rides: [], audience: arr(pack.audience) });
    } else if (scope === "audience") {
      tx.set(p.broadcastIndex, { rides: allRides, audience: [] });
    } else {
      arr(limits.keys).forEach(function (k) { tx.del(k); });
      arr(blocks.blocks).forEach(function (b) { tx.del(p.block(b.phoneHash)); });
      tx.set(p.limitIndex, { keys: [] });
      tx.set(p.blockIndex, { blocks: [] });
      tx.set(p.memberIndex, { members: [] });
      tx.set(p.broadcastIndex, { rides: [], audience: [] });
    }
    return { ok: true, confirm: true, scope: scope, deleted: counts };
  });
}

function createGroup(db, email, input, now) {
  const caller = core.cleanEmail(email);
  if (!caller) return Promise.resolve({ ok: false, error: "Sign in with Google first." });
  const body = input || {};
  const name = core.collapse(core.stripTags(body.name || "")).slice(0, 50);
  if (!name) return Promise.resolve({ ok: false, field: "name", error: "Enter a group name." });
  const slugErr = core.groupSlugError(body.groupId);
  if (slugErr) return Promise.resolve({ ok: false, field: "groupId", error: slugErr });
  const gid = core.normalizeGroupId(body.groupId);
  const parsedPhone = core.normalizePhone(body.contactPhone);
  if (!parsedPhone.ok) return Promise.resolve({ ok: false, field: "contactPhone", error: parsedPhone.error });
  const clock = now || Date.now();
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gid);
    const platform = await loadPlatformConfig(tx, clock);
    const gi = await tx.get("carpool_platform/groups_index") || { groups: [] };
    const groups = arr(gi.groups);
    const isSuper = isSuperAdminEmail(caller, platform);
    if (!isSuper) {
      if (groups.filter(function (g) { return g.status === "pending"; }).length >= 50) {
        return { ok: false, error: "Too many pending requests right now. Please try again later." };
      }
      if (groups.some(function (g) { return g.createdBy === caller && g.status === "pending"; })) {
        return { ok: false, error: "You already have a group waiting for approval." };
      }
      if (groups.filter(function (g) { return g.createdBy === caller; }).length >= platform.maxGroupsPerAccount) {
        return { ok: false, error: "Group limit reached (max " + platform.maxGroupsPerAccount + " per account)." };
      }
    }
    if (await tx.get(p.groupMeta) || groups.some(function (g) { return g.groupId === gid; })) {
      return { ok: false, field: "groupId", error: "That group link is already taken. Try another." };
    }
    const status = isSuper ? "active" : "pending";
    const enabled = isSuper;
    const cap = isSuper ? 100 : 0;
    const supportNote = isSuper ? (core.collapse(core.stripTags(body.supportNote || "")).slice(0, 80) || platform.platformSupportNote) : platform.platformSupportNote;
    const contactEmail = core.cleanEmail(body.contactEmail) || caller;
    const cfg = core.clampConfig({
      enabled: enabled,
      membersOnly: body.membersOnly !== false,
      contactEmail: contactEmail,
      supportNote: supportNote,
      adminEmails: [isSuper ? contactEmail : caller],
      dailySmsCap: cap
    });
    const meta = {
      groupId: gid,
      name: name,
      status: status,
      enabled: enabled,
      maxSeats: cfg.maxSeats,
      horizonDays: cfg.horizonDays,
      contactEmail: cfg.contactEmail,
      contactPhoneE164: parsedPhone.e164,
      supportNote: cfg.supportNote,
      updatedAt: clock
    };
    const entry = {
      groupId: gid,
      name: name,
      status: status,
      enabled: enabled,
      adminEmails: cfg.adminEmails,
      contactEmail: cfg.contactEmail,
      contactPhoneLast4: core.last4(parsedPhone.e164),
      supportNote: cfg.supportNote,
      dailySmsCap: cap,
      createdAt: clock,
      createdBy: caller
    };
    const texts = freshTexts();
    if (!isSuper && platform.platformAdminPhone && platform.dailySmsSent < platform.platformDailySmsCap) {
      platform.dailySmsSent += 1;
      tx.set("carpool_platform/config", platform);
      queueText(texts, platform.platformAdminPhone, "JumpIn group request: " + name + " (" + gid + ") " + cfg.contactEmail + " Review: https://waitlink.app/jumpin-admin.html?tab=groups", "CARPOOL_GROUP_REQUEST");
    }
    tx.set(p.groupMeta, meta);
    saveConfig(tx, cfg, p);
    tx.set(p.broadcastIndex, { rides: [], audience: [] });
    tx.set(p.memberIndex, { members: [] });
    tx.set(p.blockIndex, { blocks: [] });
    gi.groups = groups.concat([entry]);
    tx.set("carpool_platform/groups_index", gi);
    return { ok: true, group: entry, textSent: isSuper ? true : texts.length > 0, texts: texts };
  }).then(function (result) { return withOutbox(result, result.texts, gid); });
}

function listGroups(db, email, now) {
  const caller = core.cleanEmail(email);
  if (!caller) return Promise.resolve({ ok: false, error: "Sign in with Google first." });
  const clock = now || Date.now();
  return db.runTransaction(async function (tx) {
    const platform = await loadPlatformConfig(tx, clock);
    const isSuper = isSuperAdminEmail(caller, platform);
    const defCfg = await loadConfig(tx, clock, pathsFor("default"));
    const gi = await tx.get("carpool_platform/groups_index") || { groups: [] };
    const list = [];
    if (requireAdmin(caller, defCfg, platform)) {
      list.push({
        groupId: "default",
        name: "Its-OK",
        status: "active",
        enabled: defCfg.enabled,
        adminEmails: defCfg.adminEmails,
        contactEmail: defCfg.contactEmail,
        supportNote: defCfg.supportNote,
        dailySmsCap: defCfg.dailySmsCap,
        dailySmsSent: defCfg.dailySmsSent
      });
    }
    arr(gi.groups).forEach(function (g) {
      if (isSuper || arr(g.adminEmails).indexOf(caller) !== -1) list.push(g);
    });
    const gate = addressGate(await tx.get("carpool_platform/mapbox"), platform);
    const shown = Object.assign({}, platform, {
      addressValidationEnabled: gate.enabled,
      routeDistanceEnabled: gate.distance,
      placeNamesEnabled: gate.placeNames,
      mapboxToken: gate.token
    });
    if (!isSuper) delete shown.mapboxToken;
    return { ok: true, isSuperAdmin: isSuper, platform: shown, groups: list };
  });
}

function reviewGroup(db, email, input, now) {
  if (!core.cleanEmail(email)) return Promise.resolve({ ok: false, error: "This page is not available." });
  const body = input || {};
  const gid = core.normalizeGroupId(body.groupId);
  if (!gid || gid === "default") return Promise.resolve({ ok: false, error: "Choose a group." });
  const decision = body.decision;
  if (decision !== "approve" && decision !== "suspend" && decision !== "cap" && decision !== "reject") {
    return Promise.resolve({ ok: false, error: "Enter a decision." });
  }
  const clock = now || Date.now();
  return db.runTransaction(async function (tx) {
    const platform = await loadPlatformConfig(tx, clock);
    if (!isSuperAdminEmail(email, platform)) return { ok: false, error: "This page is not available." };
    const p = pathsFor(gid);
    const gi = await tx.get("carpool_platform/groups_index") || { groups: [] };
    const meta = await tx.get(p.groupMeta);
    const cfg = await loadConfig(tx, clock, p);
    const exists = meta || arr(gi.groups).some(function (g) { return g.groupId === gid; });
    if (!exists) return { ok: false, error: "Group not found." };
    if (decision === "reject") {
      const idx = await tx.get(p.broadcastIndex) || { rides: [] };
      arr(idx.rides).forEach(function (r) {
        if (r && r.rideId) {
          tx.del(p.ridePublic(r.rideId));
          tx.del(p.ridePrivate(r.rideId));
        }
      });
      tx.del(p.broadcastIndex);
      tx.del(p.memberIndex);
      tx.del(p.blockIndex);
      tx.del(p.groupMeta);
      tx.del(p.config);
      gi.groups = arr(gi.groups).filter(function (g) { return g.groupId !== gid; });
      tx.set("carpool_platform/groups_index", gi);
      return { ok: true, decision: "reject", groupId: gid };
    }
    if (decision === "approve") {
      cfg.enabled = true;
      cfg.dailySmsCap = Math.max(100, Number(body.dailySmsCap || cfg.dailySmsCap || 100));
    } else if (decision === "suspend") {
      cfg.enabled = false;
    } else {
      cfg.dailySmsCap = Math.max(0, Math.min(2000, Math.round(Number(body.dailySmsCap) || 0)));
    }
    const texts = freshTexts();
    const wasPending = !meta || meta.status === "pending";
    if (decision === "approve" && wasPending && meta && meta.contactPhoneE164) {
      const platform = await loadPlatformConfig(tx, clock);
      if (platform.dailySmsSent < platform.platformDailySmsCap) {
        platform.dailySmsSent += 1;
        tx.set("carpool_platform/config", platform);
        queueText(texts, meta.contactPhoneE164, "JumpIn group \"" + (meta.name || gid) + "\" approved! Share: https://waitlink.app/jumpin?g=" + encodeURIComponent(gid), "CARPOOL_GROUP_APPROVED");
      }
    }
    const nextStatus = decision === "suspend" ? "suspended" : (decision === "approve" ? "active" : (meta && meta.status) || "active");
    const nextMeta = Object.assign({}, meta || { groupId: gid, name: gid }, { status: nextStatus, enabled: cfg.enabled, updatedAt: clock });
    tx.set(p.groupMeta, nextMeta);
    saveConfig(tx, cfg, p);
    gi.groups = arr(gi.groups).map(function (g) {
      if (g.groupId !== gid) return g;
      return Object.assign({}, g, { status: nextStatus, enabled: cfg.enabled, dailySmsCap: cfg.dailySmsCap });
    });
    tx.set("carpool_platform/groups_index", gi);
    const orgTextSent = decision !== "approve" || !wasPending || !(meta && meta.contactPhoneE164) || texts.length > 0;
    return { ok: true, decision: decision, groupId: gid, status: nextStatus, dailySmsCap: cfg.dailySmsCap, textSent: orgTextSent, texts: texts };
  }).then(function (result) { return withOutbox(result, result.texts, gid); });
}

function savePlatformConfig(db, email, input, now) {
  if (!core.cleanEmail(email)) return Promise.resolve({ ok: false, error: "This page is not available." });
  const body = input || {};
  const clock = now || Date.now();
  return db.runTransaction(async function (tx) {
    const prev = await loadPlatformConfig(tx, clock);
    const prevGate = addressGate(await tx.get("carpool_platform/mapbox"), prev);
    if (!isSuperAdminEmail(email, prev)) return { ok: false, error: "This page is not available." };
    const nextCap = body.platformDailySmsCap != null ? Math.max(0, Math.min(10000, Math.round(Number(body.platformDailySmsCap) || 0))) : prev.platformDailySmsCap;
    let nextMaxGroups = prev.maxGroupsPerAccount;
    if (body.maxGroupsPerAccount !== undefined && body.maxGroupsPerAccount !== null) {
      const parsedMaxGroups = Number(body.maxGroupsPerAccount);
      if (!Number.isInteger(parsedMaxGroups) || parsedMaxGroups < 1 || parsedMaxGroups > 20) {
        return { ok: false, error: "Max groups per email must be a whole number between 1 and 20." };
      }
      nextMaxGroups = parsedMaxGroups;
    }
    const nextEnabled = body.platformEnabled !== undefined ? body.platformEnabled !== false : prev.platformEnabled;
    const nextIos = body.iosThemeEnabled !== undefined ? body.iosThemeEnabled === true : prev.iosThemeEnabled;
    const nextBroadcastSms = body.broadcastSmsEnabled !== undefined ? body.broadcastSmsEnabled !== false : prev.broadcastSmsEnabled;
    const nextNeedARide = body.needARideEnabled !== undefined ? body.needARideEnabled === true : prev.needARideEnabled;
    const nextAddress = body.addressValidationEnabled !== undefined ? body.addressValidationEnabled === true : prevGate.enabled;
    let nextDistance = body.routeDistanceEnabled !== undefined ? body.routeDistanceEnabled === true : prevGate.distance;
    let nextPlaceNames = body.placeNamesEnabled !== undefined ? body.placeNamesEnabled === true : prevGate.placeNames;
    if (!nextAddress) {
      nextDistance = false;
      nextPlaceNames = false;
    }
    let nextToken = prevGate.token || "";
    if (body.mapboxToken !== undefined && String(body.mapboxToken).trim()) {
      const cleaned = cleanMapboxToken(body.mapboxToken);
      if (!cleaned) return { ok: false, error: "Enter a Mapbox token that starts with pk. or sk." };
      nextToken = cleaned;
    }
    const nextBanner = body.maintenanceMessage !== undefined ? core.collapse(core.stripTags(body.maintenanceMessage || "")).slice(0, 200) : prev.maintenanceMessage;
    const nextSupport = body.platformSupportNote !== undefined
      ? (core.collapse(core.stripTags(body.platformSupportNote || "")).slice(0, 80) || PLATFORM_SUPPORT_NOTE)
      : prev.platformSupportNote;
    const nextAdminEmail = body.platformAdminEmail !== undefined
      ? (core.cleanEmail(body.platformAdminEmail) || prev.platformAdminEmail)
      : prev.platformAdminEmail;
    const nextSuperAdmins = body.superAdminEmails !== undefined
      ? core.cleanAdminEmails(body.superAdminEmails, true, SUPERADMIN_EMAIL)
      : prev.superAdminEmails;
    let nextAdminPhone = prev.platformAdminPhone;
    if (body.platformAdminPhone !== undefined && String(body.platformAdminPhone).trim()) {
      const parsed = core.normalizePhone(body.platformAdminPhone);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      nextAdminPhone = parsed.e164;
    }
    const nextCompleteEnabled = body.completeTripsEnabled !== undefined ? body.completeTripsEnabled !== false : prev.completeTripsEnabled;
    const nextCompleteInterval = body.completeTripsIntervalMinutes != null && [5, 10, 15, 30].indexOf(Number(body.completeTripsIntervalMinutes)) !== -1
      ? Number(body.completeTripsIntervalMinutes)
      : prev.completeTripsIntervalMinutes;
    const nextRetainEnabled = body.retainTripsEnabled !== undefined ? body.retainTripsEnabled !== false : prev.retainTripsEnabled;
    const nextRetainInterval = body.retainTripsIntervalHours != null && [24, 48, 72].indexOf(Number(body.retainTripsIntervalHours)) !== -1
      ? Number(body.retainTripsIntervalHours)
      : prev.retainTripsIntervalHours;
    const next = {
      platformEnabled: nextEnabled,
      iosThemeEnabled: nextIos,
      broadcastSmsEnabled: nextBroadcastSms,
      needARideEnabled: nextNeedARide,
      maintenanceMessage: nextBanner,
      platformSupportNote: nextSupport,
      platformAdminEmail: nextAdminEmail,
      superAdminEmails: nextSuperAdmins,
      platformAdminPhone: nextAdminPhone,
      platformDailySmsCap: nextCap,
      maxGroupsPerAccount: nextMaxGroups,
      dailySmsDay: prev.dailySmsDay,
      dailySmsSent: prev.dailySmsSent,
      completeTripsEnabled: nextCompleteEnabled,
      completeTripsIntervalMinutes: nextCompleteInterval,
      lastCompleteRunAt: prev.lastCompleteRunAt,
      retainTripsEnabled: nextRetainEnabled,
      retainTripsIntervalHours: nextRetainInterval,
      lastRetainRunAt: prev.lastRetainRunAt,
      addressValidationEnabled: nextAddress,
      routeDistanceEnabled: nextDistance,
      placeNamesEnabled: nextPlaceNames,
      mapboxToken: nextToken
    };
    tx.set("carpool_platform/config", next);
    tx.set("carpool_platform/mapbox", {
      addressValidationEnabled: nextAddress,
      routeDistanceEnabled: nextDistance,
      placeNamesEnabled: nextPlaceNames,
      mapboxToken: nextToken
    });
    tx.set("carpool_platform/public_notice", {
      platformEnabled: nextEnabled,
      iosThemeEnabled: nextIos,
      needARideEnabled: nextNeedARide,
      addressValidationEnabled: nextAddress,
      routeDistanceEnabled: nextDistance,
      placeNamesEnabled: nextPlaceNames,
      maintenanceMessage: nextBanner,
      updatedAt: clock
    });
    return { ok: true, platform: next };
  });
}

function placeLabel(text) {
  return core.collapse(String(text || "")).replace(/, (United States|Canada)$/, "");
}

function suggestionLabel(row) {
  const full = placeLabel((row && row.full_address) || "");
  const name = core.collapse((row && (row.name_preferred || row.name)) || "");
  const place = placeLabel((row && row.place_formatted) || "");
  const feature = String((row && row.feature_type) || "");
  if (feature === "poi" && name) {
    const where = full || place;
    const withName = where && where.toLowerCase().indexOf(name.toLowerCase()) === -1 ? (name + ", " + where) : (where || name);
    return core.collapse(withName).slice(0, 80);
  }
  const combined = core.collapse([name, place].filter(Boolean).join(", "));
  const label = full.length && full.length <= 80 ? full : combined;
  return core.collapse(label).slice(0, 80);
}

const SUGGEST_PLACE_WORD = {
  market: true, center: true, centre: true, supercenter: true, plaza: true, store: true,
  shop: true, services: true, pharmacy: true, club: true, mart: true, road: true,
  street: true, drive: true, avenue: true, court: true, lane: true, way: true,
  boulevard: true, trail: true, loop: true, hill: true, highway: true, pike: true,
  place: true, rd: true, st: true, dr: true, ave: true, ct: true, ln: true, blvd: true,
  hwy: true, in: true, the: true, of: true, teeter: true, foods: true, lion: true, depot: true
};

const SUGGEST_FILLER = { in: true, at: true, near: true, the: true, of: true, by: true, on: true };

const SUGGEST_REGIONS = [
  ["newfoundland and labrador", "Newfoundland and Labrador"],
  ["prince edward island", "Prince Edward Island"],
  ["northwest territories", "Northwest Territories"],
  ["district of columbia", "District of Columbia"],
  ["british columbia", "British Columbia"],
  ["north carolina", "North Carolina"],
  ["south carolina", "South Carolina"],
  ["north dakota", "North Dakota"],
  ["south dakota", "South Dakota"],
  ["west virginia", "West Virginia"],
  ["new hampshire", "New Hampshire"],
  ["new brunswick", "New Brunswick"],
  ["nova scotia", "Nova Scotia"],
  ["rhode island", "Rhode Island"],
  ["massachusetts", "Massachusetts"],
  ["pennsylvania", "Pennsylvania"],
  ["saskatchewan", "Saskatchewan"],
  ["connecticut", "Connecticut"],
  ["mississippi", "Mississippi"],
  ["washington", "Washington"],
  ["california", "California"],
  ["new jersey", "New Jersey"],
  ["new mexico", "New Mexico"],
  ["new york", "New York"],
  ["wisconsin", "Wisconsin"],
  ["tennessee", "Tennessee"],
  ["minnesota", "Minnesota"],
  ["louisiana", "Louisiana"],
  ["kentucky", "Kentucky"],
  ["colorado", "Colorado"],
  ["michigan", "Michigan"],
  ["maryland", "Maryland"],
  ["nebraska", "Nebraska"],
  ["missouri", "Missouri"],
  ["illinois", "Illinois"],
  ["virginia", "Virginia"],
  ["oklahoma", "Oklahoma"],
  ["delaware", "Delaware"],
  ["arkansas", "Arkansas"],
  ["alabama", "Alabama"],
  ["indiana", "Indiana"],
  ["florida", "Florida"],
  ["georgia", "Georgia"],
  ["arizona", "Arizona"],
  ["ontario", "Ontario"],
  ["montana", "Montana"],
  ["wyoming", "Wyoming"],
  ["vermont", "Vermont"],
  ["nunavut", "Nunavut"],
  ["alberta", "Alberta"],
  ["manitoba", "Manitoba"],
  ["quebec", "Quebec"],
  ["hawaii", "Hawaii"],
  ["alaska", "Alaska"],
  ["kansas", "Kansas"],
  ["nevada", "Nevada"],
  ["oregon", "Oregon"],
  ["idaho", "Idaho"],
  ["texas", "Texas"],
  ["maine", "Maine"],
  ["ohio", "Ohio"],
  ["utah", "Utah"],
  ["iowa", "Iowa"],
  ["yukon", "Yukon"]
];

const SUGGEST_ABBR = {
  AL: "AL", AK: "AK", AZ: "AZ", AR: "AR", CA: "CA", CO: "CO", CT: "CT", DC: "DC",
  DE: "DE", FL: "FL", GA: "GA", HI: "HI", ID: "ID", IL: "IL", IN: "IN", IA: "IA",
  KS: "KS", KY: "KY", LA: "LA", ME: "ME", MD: "MD", MA: "MA", MI: "MI", MN: "MN",
  MS: "MS", MO: "MO", MT: "MT", NE: "NE", NV: "NV", NH: "NH", NJ: "NJ", NM: "NM",
  NY: "NY", NC: "NC", ND: "ND", OH: "OH", OK: "OK", OR: "OR", PA: "PA", RI: "RI",
  SC: "SC", SD: "SD", TN: "TN", TX: "TX", UT: "UT", VT: "VT", VA: "VA", WA: "WA",
  WV: "WV", WI: "WI", WY: "WY", AB: "AB", BC: "BC", MB: "MB", NB: "NB", NL: "NL",
  NS: "NS", NT: "NT", NU: "NU", ON: "ON", PE: "PE", QC: "QC", SK: "SK", YT: "YT"
};

function trailingRegion(text) {
  const lower = String(text || "").toLowerCase();
  for (let i = 0; i < SUGGEST_REGIONS.length; i++) {
    const name = SUGGEST_REGIONS[i][0];
    if (lower === name || lower.endsWith(" " + name)) {
      return { length: name.length, display: SUGGEST_REGIONS[i][1] };
    }
  }
  const parts = String(text || "").split(" ").filter(Boolean);
  if (!parts.length) return null;
  const last = parts[parts.length - 1].replace(/[^A-Za-z]/g, "").toUpperCase();
  if (last.length === 2 && SUGGEST_ABBR[last]) return { length: parts[parts.length - 1].length, display: SUGGEST_ABBR[last] };
  return null;
}

function peelCity(text) {
  const words = core.collapse(text).split(" ").filter(Boolean);
  while (words.length && SUGGEST_FILLER[words[words.length - 1].toLowerCase()]) words.pop();
  if (words.length < 2 || /^\d/.test(words[0])) return null;
  const lastRaw = words[words.length - 1];
  const last = lastRaw.replace(/[^A-Za-z]/g, "");
  if (last.length < 3 || SUGGEST_PLACE_WORD[last.toLowerCase()]) return null;
  const headWords = words.slice(0, -1);
  while (headWords.length && SUGGEST_FILLER[headWords[headWords.length - 1].toLowerCase()]) headWords.pop();
  const head = core.collapse(headWords.join(" "));
  if (head.length < 2) return null;
  return { head: head, city: lastRaw };
}

function suggestFocus(query, groupTown) {
  const q = core.collapse(query);
  const town = core.collapse(groupTown).slice(0, 40);
  const comma = q.indexOf(",");
  if (comma > 0) {
    let head = core.collapse(q.slice(0, comma));
    let place = core.collapse(q.slice(comma + 1)).slice(0, 40);
    const onlyRegion = trailingRegion(place);
    if (onlyRegion && place.toLowerCase() === onlyRegion.display.toLowerCase()) {
      const peeled = peelCity(head);
      if (peeled) {
        head = peeled.head;
        place = core.collapse(peeled.city + ", " + place).slice(0, 40);
      }
    }
    if (place.length >= 2 && head.length >= 2) {
      return { q: head.slice(0, 80), near: place, store: !/^\d/.test(head) };
    }
  }
  const region = trailingRegion(q);
  if (region && q.length > region.length + 1) {
    const rest = core.collapse(q.slice(0, q.length - region.length).replace(/[,\s]+$/, ""));
    const peeled = peelCity(rest);
    if (peeled) {
      return {
        q: peeled.head.slice(0, 80),
        near: core.collapse(peeled.city + ", " + region.display).slice(0, 40),
        store: !/^\d/.test(peeled.head)
      };
    }
    if (rest.length >= 2) return { q: rest.slice(0, 80), near: region.display.slice(0, 40), store: !/^\d/.test(rest) };
  }
  const peeled = peelCity(q);
  if (peeled) return { q: peeled.head.slice(0, 80), near: peeled.city.slice(0, 40), store: true };
  return { q: q.slice(0, 80), near: town, store: !/^\d/.test(q) };
}

function keepStoreHit(row, storeQuery) {
  const store = core.collapse(storeQuery).toLowerCase();
  if (!store || /^\d/.test(store)) return true;
  const blob = core.collapse([
    row && (row.name_preferred || row.name),
    row && row.full_address,
    row && row.label
  ].filter(Boolean).join(" ")).toLowerCase().replace(/[^a-z0-9]/g, "");
  const compact = store.replace(/[^a-z0-9]/g, "");
  if (compact && blob.indexOf(compact) !== -1) return true;
  const tokens = store.split(" ").map(function (word) { return word.replace(/[^a-z0-9]/g, ""); }).filter(function (word) { return word.length >= 3; });
  return tokens.length > 0 && tokens.every(function (token) { return blob.indexOf(token) !== -1; });
}

function mapboxSuggest(token, query, sessionToken, placeNames, near, store) {
  const params = new URLSearchParams({
    q: query,
    access_token: token,
    session_token: sessionToken || ("s_" + Date.now()),
    language: "en",
    limit: "5",
    country: "US,CA",
    types: placeNames ? "address,street,poi" : "address,street"
  });
  if (store && placeNames) params.set("types", "poi");
  const town = core.collapse(near || "");
  if (town) params.set("near", town);
  const url = "https://api.mapbox.com/search/searchbox/v1/suggest?" + params.toString();
  return fetch(url, { signal: AbortSignal.timeout(4000) }).then(function (res) {
    if (!res.ok) return [];
    return res.json();
  }).then(function (body) {
    const rows = body && Array.isArray(body.suggestions) ? body.suggestions : [];
    const out = [];
    rows.forEach(function (row) {
      if (store && !keepStoreHit(row, query)) return;
      const label = suggestionLabel(row);
      const mapboxId = cleanMapboxId(row && row.mapbox_id);
      if (!label || out.some(function (item) { return item.label === label; })) return;
      const item = { label: label };
      if (mapboxId) item.mapboxId = mapboxId;
      out.push(item);
    });
    return out.slice(0, 5);
  }).catch(function () { return []; });
}

function suggestAddress(db, input, lookup) {
  const q = core.collapse(String((input && input.q) || "")).slice(0, 80);
  if (q.length < 4) return Promise.resolve({ ok: true, suggestions: [] });
  const session = String((input && input.sessionToken) || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  return db.runTransaction(async function (tx) {
    const platform = await loadPlatformConfig(tx, Date.now());
    const gate = addressGate(await tx.get("carpool_platform/mapbox"), platform);
    const config = await loadConfig(tx, Date.now(), pathsFor(gidOf(input)));
    return { enabled: gate.enabled === true, token: gate.token || "", placeNames: gate.placeNames === true, near: config.searchTown || "" };
  }).then(function (gate) {
    if (!gate.enabled || !gate.token) return { ok: true, suggestions: [] };
    return Promise.resolve().then(function () {
      const focus = suggestFocus(q, gate.near);
      return (lookup || mapboxSuggest)(gate.token, focus.q, session, gate.placeNames, focus.near, focus.store);
    }).then(function (suggestions) {
      const rows = Array.isArray(suggestions) ? suggestions : [];
      return {
        ok: true,
        suggestions: rows.map(function (row) {
          const label = core.collapse(row && row.label).slice(0, 80);
          if (!label) return null;
          const item = { label: label };
          const mapboxId = cleanMapboxId(row && (row.mapboxId || row.mapbox_id));
          if (mapboxId) item.mapboxId = mapboxId;
          return item;
        }).filter(Boolean).slice(0, 5)
      };
    }, function () {
      return { ok: true, suggestions: [] };
    });
  });
}

function mapboxRetrieve(token, mapboxId, sessionToken) {
  const params = new URLSearchParams({
    access_token: token,
    session_token: sessionToken || ("s_" + Date.now())
  });
  const url = "https://api.mapbox.com/search/searchbox/v1/retrieve/" + encodeURIComponent(mapboxId) + "?" + params.toString();
  return fetch(url, { signal: AbortSignal.timeout(4000) }).then(function (res) {
    if (!res.ok) return null;
    return res.json();
  }).then(function (body) {
    const feature = body && Array.isArray(body.features) ? body.features[0] : null;
    if (!feature) return null;
    const props = feature.properties || {};
    const coords = feature.geometry && Array.isArray(feature.geometry.coordinates)
      ? feature.geometry.coordinates
      : (props.coordinates ? [props.coordinates.longitude, props.coordinates.latitude] : null);
    const lon = coords ? Number(coords[0]) : NaN;
    const lat = coords ? Number(coords[1]) : NaN;
    const label = suggestionLabel(props);
    if (!label || !Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    return { label: label, lon: lon, lat: lat };
  }).catch(function () { return null; });
}

function mapboxDriveMeters(token, fromPoint, toPoint) {
  const path = Number(fromPoint.lon).toFixed(6) + "," + Number(fromPoint.lat).toFixed(6) + ";" + Number(toPoint.lon).toFixed(6) + "," + Number(toPoint.lat).toFixed(6);
  const params = new URLSearchParams({
    access_token: token,
    overview: "false",
    alternatives: "false"
  });
  const url = "https://api.mapbox.com/directions/v5/mapbox/driving/" + path + "?" + params.toString();
  return fetch(url, { signal: AbortSignal.timeout(4000) }).then(function (res) {
    if (!res.ok) return 0;
    return res.json();
  }).then(function (body) {
    const meters = body && Array.isArray(body.routes) && body.routes[0] ? Number(body.routes[0].distance) : 0;
    return positiveMeters(Math.round(meters));
  }).catch(function () { return 0; });
}

function mapboxMeasure(token, req, deps) {
  const retrieve = deps && deps.retrieve ? deps.retrieve : mapboxRetrieve;
  const drive = deps && deps.drive ? deps.drive : mapboxDriveMeters;
  return Promise.all([
    retrieve(token, req.fromId, req.fromSession),
    retrieve(token, req.toId, req.toSession)
  ]).then(function (points) {
    const fromPoint = points[0];
    const toPoint = points[1];
    if (!fromPoint || !toPoint) return 0;
    if (placeLabel(fromPoint.label) !== placeLabel(req.from) || placeLabel(toPoint.label) !== placeLabel(req.to)) return 0;
    return drive(token, fromPoint, toPoint);
  }).then(function (meters) {
    return positiveMeters(meters);
  }, function () { return 0; });
}

function measureRoute(db, input, lookup, now) {
  const body = input || {};
  const from = core.collapse(String(body.from || "")).slice(0, 80);
  const to = core.collapse(String(body.to || "")).slice(0, 80);
  const fromId = cleanMapboxId(body.fromMapboxId);
  const toId = cleanMapboxId(body.toMapboxId);
  const fromSession = String(body.fromSession || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  const toSession = String(body.toSession || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  if (from.length < 2 || to.length < 2 || !fromId || !toId || from === to || fromId === toId || fromSession.length < 8 || toSession.length < 8) {
    return Promise.resolve({ ok: true });
  }
  return db.runTransaction(async function (tx) {
    const platform = await loadPlatformConfig(tx, Date.now());
    const gate = addressGate(await tx.get("carpool_platform/mapbox"), platform);
    return { enabled: gate.enabled === true, distance: gate.distance === true, token: gate.token || "" };
  }).then(function (gate) {
    if (!gate.enabled || !gate.distance || !gate.token) return { ok: true };
    const req = { from: from, to: to, fromId: fromId, toId: toId, fromSession: fromSession, toSession: toSession };
    return Promise.resolve().then(function () {
      return (lookup || mapboxMeasure)(gate.token, req);
    }).then(function (meters) {
      const n = positiveMeters(meters);
      if (!n) return { ok: true };
      const exp = (Number(now) || Date.now()) + DISTANCE_PROOF_MS;
      return { ok: true, meters: n, proof: distanceProof(gate.token, from, to, n, exp) };
    }, function () {
      return { ok: true };
    });
  });
}

function searchMembers(db, email, input, now) {
  if (!core.cleanEmail(email)) return Promise.resolve({ ok: false, error: "This page is not available." });
  const body = input || {};
  const query = core.collapse(core.stripTags(String(body.query || ""))).slice(0, 60);
  if (!query) return Promise.resolve({ ok: false, error: "Enter a name, phone number, or last 4 digits." });
  const clock = now || Date.now();
  const digits = query.replace(/\D/g, "");
  const parsedPhone = core.normalizePhone(query);
  const targetHash = parsedPhone.ok ? core.phoneHash16(parsedPhone.e164) : "";
  const isLast4 = digits.length === 4 && !parsedPhone.ok;
  const nameQuery = query.toLowerCase();
  return db.runTransaction(async function (tx) {
    const platform = await loadPlatformConfig(tx, clock);
    if (!isSuperAdminEmail(email, platform)) return { ok: false, error: "This page is not available." };
    const gi = await tx.get("carpool_platform/groups_index") || { groups: [] };
    const groupIds = ["default"];
    arr(gi.groups).forEach(function (g) {
      if (g && g.groupId && groupIds.indexOf(g.groupId) === -1) groupIds.push(g.groupId);
    });
    const results = [];
    for (let gIdx = 0; gIdx < groupIds.length; gIdx++) {
      const gid = groupIds[gIdx];
      const p = pathsFor(gid);
      const meta = gid === "default" ? null : await tx.get(p.groupMeta);
      const cfg = await loadConfig(tx, clock, p);
      const mPack = await tx.get(p.memberIndex) || { members: [] };
      const members = arr(mPack.members);
      const bPack = await tx.get(p.broadcastIndex) || { rides: [], audience: [] };
      const byHash = {};
      function slot(hash, name) {
        if (!byHash[hash]) byHash[hash] = { phoneE164: "", name: name || "", trips: [] };
        else if (name && !byHash[hash].name) byHash[hash].name = name;
        return byHash[hash];
      }
      arr(bPack.audience).forEach(function (a) {
        if (a && a.phoneE164) slot(core.phoneHash16(a.phoneE164), a.name).phoneE164 = a.phoneE164;
      });
      const rides = arr(bPack.rides);
      for (let rIdx = 0; rIdx < rides.length; rIdx++) {
        const row = rides[rIdx];
        const ride = row && row.rideId ? await tx.get(p.ridePrivate(row.rideId)) : null;
        if (!ride) continue;
        const when = core.formatWhen(ride.departAt, ride.timeZone);
        const dSlot = slot(core.phoneHash16(ride.driverPhoneE164), ride.driverName);
        dSlot.phoneE164 = ride.driverPhoneE164;
        dSlot.trips.push({ rideId: ride.rideId, from: ride.from, to: ride.to, when: when, role: "Driver", status: ride.status });
        const resKeys = arr(ride.activeReservationDocIds);
        for (let k = 0; k < resKeys.length; k++) {
          const res = await tx.get(resKeys[k]);
          if (res && res.phoneE164) {
            const rSlot = slot(core.phoneHash16(res.phoneE164), res.name);
            rSlot.phoneE164 = res.phoneE164;
            rSlot.trips.push({
              rideId: ride.rideId,
              from: ride.from,
              to: ride.to,
              when: when,
              role: "Rider (" + res.seats + ")",
              status: ride.status
            });
          }
        }
      }
      const groupName = meta ? meta.name : (gid === "default" ? "Its-OK" : gid);
      const organizerEmail = (meta && meta.contactEmail) || cfg.contactEmail;
      const organizerPhone = (meta && meta.contactPhoneE164) || platform.platformAdminPhone;
      const seenHashes = {};
      members.forEach(function (m) {
        seenHashes[m.phoneHash] = true;
        const hit = (targetHash && m.phoneHash === targetHash) ||
          (isLast4 && m.phoneLast4 === digits) ||
          (String(m.name).toLowerCase().indexOf(nameQuery) !== -1);
        if (!hit) return;
        const info = byHash[m.phoneHash];
        results.push({
          name: m.name,
          phone: m.phoneE164 || (info && info.phoneE164) || ("•••• " + m.phoneLast4),
          phoneLast4: m.phoneLast4,
          groupId: gid,
          groupName: groupName,
          organizerEmail: organizerEmail,
          organizerPhone: organizerPhone,
          addedAt: m.addedAt,
          trips: info ? info.trips : []
        });
      });
      Object.keys(byHash).forEach(function (hash) {
        if (seenHashes[hash]) return;
        const info = byHash[hash];
        const last4 = info.phoneE164 ? core.last4(info.phoneE164) : "";
        const dispName = info.name || "Rider / Driver";
        const hit = (targetHash && hash === targetHash) ||
          (isLast4 && last4 === digits) ||
          (dispName.toLowerCase().indexOf(nameQuery) !== -1);
        if (!hit) return;
        results.push({
          name: dispName,
          phone: info.phoneE164,
          phoneLast4: last4,
          groupId: gid,
          groupName: groupName,
          organizerEmail: organizerEmail,
          organizerPhone: organizerPhone,
          addedAt: 0,
          trips: info.trips
        });
      });
    }
    return { ok: true, results: results.slice(0, 100) };
  });
}

function postRideRequest(db, input, now, rng) {
  const checked = core.requestErrors(input || {});
  if (checked.error) return Promise.resolve({ ok: false, field: checked.field, error: checked.error });
  const fields = checked.value;
  let parsed = null;
  try { parsed = core.zonedToUtc(fields.date, fields.time, input.timeZone); } catch (err) { parsed = null; }
  if (parsed == null) return Promise.resolve({ ok: false, field: "time", error: "Choose a later time." });
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: false, error: gErr };
    const texts = freshTexts();
    const platform = await loadPlatformConfig(tx, now);
    const gate = addressGate(await tx.get("carpool_platform/mapbox"), platform);
    if (!platform.platformEnabled) return { ok: false, error: platform.maintenanceMessage || "JumpIn is temporarily paused for maintenance." };
    if (!platform.needARideEnabled) return { ok: false, error: "Need a Ride is currently disabled." };
    const config = await loadConfig(tx, now, p);
    if (!config.enabled) return { ok: false, error: "JumpIn is not open yet." };
    const idemKey = input && input.idempotencyKey ? String(input.idempotencyKey) : "";
    if (idemKey) {
      const existingIdem = await tx.get(p.limit("req_" + idemKey));
      if (existingIdem && existingIdem.expiresAt > now) {
        return { ok: true, already: true, rideId: existingIdem.rideId, reservationId: existingIdem.reservationId, secret: existingIdem.secret, status: existingIdem.status, kind: "request", textSent: false, texts: [] };
      }
    }
    const depart = core.departureError(fields.date, fields.time, input.timeZone, now, config.horizonDays);
    if (depart.error) return { ok: false, field: "time", error: depart.error };
    if (fields.seats > config.maxSeats) return { ok: false, field: "seats", error: "Choose seats from 1 to " + config.maxSeats + "." };
    const notMember = await memberError(tx, config, fields.phone, p);
    if (notMember) return { ok: false, field: "phone", error: notMember, memberDenied: true, contactEmail: config.contactEmail };
    if (await tx.get(p.block(core.phoneHash16(fields.phone)))) return { ok: false, error: "This number cannot post right now." };
    const phone = await tx.get(p.phone(fields.phone)) || { postsDay: core.utcDay(now), postsToday: 0, activeReservations: 0 };
    const today = core.postsToday(phone, now);
    if (today >= config.maxPostsPerPhonePerDay) return { ok: false, error: "You reached today's post limit." };
    const rideId = core.randomId("ride_", rng);
    const reservationId = core.randomId("res_", rng);
    const secret = core.randomSecret(rng);
    const status = config.requireRideApproval ? "pending" : "open";
    const ride = {
      rideId: rideId,
      groupId: p.groupId,
      kind: "request",
      status: status,
      from: fields.from,
      to: fields.to,
      departAt: parsed,
      durationMinutes: 60,
      timeZone: input.timeZone || "UTC",
      seatsTotal: fields.seats,
      seatsLeft: fields.seats,
      seatsRequested: fields.seats,
      rideCost: fields.rideCost || 0,
      note: fields.note,
      driverName: "",
      driverPhoneE164: "",
      driverPhoneHash: "",
      requesterName: fields.name,
      requesterPhoneE164: fields.phone,
      requesterPhoneHash: core.phoneHash16(fields.phone),
      requesterReservationId: reservationId,
      requesterSecretHash: core.sha256Hex(secret),
      editSecretHash: core.sha256Hex(secret),
      tokenIssuedAt: now,
      activeReservationDocIds: [],
      smsSent: 0,
      createdAt: now,
      updatedAt: now
    };
    const requestMeters = acceptedDistance(gate, fields.from, fields.to, input && input.distanceProof, now);
    if (requestMeters) ride.distanceMeters = requestMeters;
    const msg = core.systemMessage(status === "pending" ? "Ride request submitted for approval." : "Ride request posted — waiting for a driver.", now, 1);
    const pub = core.publicRide(ride, [], [msg]);
    pub.updatedAt = now;
    const sent = canSendBoth(config, platform, now);
    if (sent) {
      ride.smsSent = 1;
      bumpSms(config, platform);
      const body = status === "pending"
        ? "JumpIn request pending (" + shortRoute(fields.from, fields.to) + "): " + manageUrl("seat", reservationId, secret, rideId, p.groupId)
        : "JumpIn request (" + shortRoute(fields.from, fields.to) + "): " + manageUrl("seat", reservationId, secret, rideId, p.groupId);
      queueText(texts, fields.phone, body, "CARPOOL_REQUEST_LINK");
    }
    phone.postsDay = core.utcDay(now);
    phone.postsToday = today + 1;
    phone.updatedAt = now;
    tx.set(p.ridePrivate(rideId), ride);
    tx.set(p.ridePublic(rideId), sealPublic(pub));
    tx.set(p.phone(fields.phone), phone);
    if (idemKey) {
      tx.set(p.limit("req_" + idemKey), { rideId: rideId, reservationId: reservationId, secret: secret, status: status, expiresAt: now + core.IDEMPOTENCY_MS });
    }
    await touchAudience(tx, fields.phone, fields.name, "rider", now, p);
    await rememberRide(tx, ride, [], p);
    saveConfig(tx, config, p, sent ? platform : null);
    return {
      ok: true,
      rideId: rideId,
      reservationId: reservationId,
      secret: secret,
      status: status,
      kind: "request",
      textSent: sent,
      texts: texts,
      error: sent ? "" : "Request posted on this browser. Text could not be sent right now."
    };
  }).then(function (result) {
    return withOutbox(result, result.texts, gidOf(input));
  });
}

function claimRideRequest(db, input, now, rng) {
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: false, error: gErr };
    const texts = freshTexts();
    const platform = await loadPlatformConfig(tx, now);
    if (!platform.platformEnabled) return { ok: false, error: platform.maintenanceMessage || "JumpIn is temporarily paused for maintenance." };
    if (!platform.needARideEnabled) return { ok: false, error: "Need a Ride is currently disabled." };
    const config = await loadConfig(tx, now, p);
    if (!config.enabled) return { ok: false, error: "JumpIn is not open yet." };
    const ride = await tx.get(p.ridePrivate(input && input.rideId));
    if (ride && ride.claimedFromRequest && input && input.idempotencyKey && ride.claimIdempotencyKey === input.idempotencyKey && ride.claimIdempotencySecret && ride.claimIdempotencyExpiresAt > now) {
      return { ok: true, rideId: ride.rideId, secret: ride.claimIdempotencySecret, already: true, ride: await tx.get(p.ridePublic(ride.rideId)), textSent: false, texts: [] };
    }
    if (!ride || ride.kind !== "request" || ride.status !== "open" || ride.departAt <= now) {
      return { ok: false, error: "This ride request is no longer open." };
    }
    const checked = core.claimErrors(input || {}, ride.seatsRequested || 1);
    if (checked.error) return { ok: false, field: checked.field, error: checked.error };
    const fields = checked.value;
    if (fields.seats > config.maxSeats) return { ok: false, field: "seats", error: "Choose seats from " + (ride.seatsRequested || 1) + " to " + config.maxSeats + "." };
    if (fields.phone === ride.requesterPhoneE164) return { ok: false, error: "You cannot drive your own ride request." };
    const notMember = await memberError(tx, config, fields.phone, p);
    if (notMember) return { ok: false, field: "phone", error: notMember, memberDenied: true, contactEmail: config.contactEmail };
    if (await tx.get(p.block(core.phoneHash16(fields.phone)))) return { ok: false, error: "This number cannot post right now." };
    const driverSecret = core.randomSecret(rng);
    const resKey = p.reservation(ride.rideId, ride.requesterPhoneE164);
    const resId = ride.requesterReservationId || core.randomId("res_", rng);
    const resRow = {
      reservationId: resId,
      rideId: ride.rideId,
      name: ride.requesterName,
      phoneE164: ride.requesterPhoneE164,
      phoneHash: ride.requesterPhoneHash,
      tokenHash: ride.requesterSecretHash,
      seats: ride.seatsRequested || 1,
      dropoff: ride.note || "",
      driverSeenAt: now,
      status: "active",
      createdAt: now,
      updatedAt: now
    };
    const drvPhone = await tx.get(p.phone(fields.phone)) || {};
    ride.kind = "offer";
    ride.claimedFromRequest = true;
    ride.claimedAt = now;
    ride.driverName = fields.name;
    ride.driverPhoneE164 = fields.phone;
    ride.driverPhoneHash = core.phoneHash16(fields.phone);
    ride.driverTripCount = Number(drvPhone.completedTrips) || 0;
    ride.vehicle = fields.vehicle || "";
    ride.driverTokenHash = core.hashSecret(driverSecret);
    ride.claimIdempotencyKey = (input && input.idempotencyKey) || "";
    ride.claimIdempotencySecret = driverSecret;
    ride.claimIdempotencyExpiresAt = now + core.IDEMPOTENCY_MS;
    ride.tokenIssuedAt = now;
    ride.seatsTotal = fields.seats;
    ride.seatsLeft = fields.seats - (ride.seatsRequested || 1);
    ride.durationMinutes = fields.durationMinutes || 60;
    ride.note = fields.note || "";
    ride.activeReservationDocIds = [resKey];
    ride.updatedAt = now;
    const prevPub = await tx.get(p.ridePublic(ride.rideId)) || { messages: [] };
    const msgs = arr(prevPub.messages).concat([core.systemMessage(fields.name + " offered to drive this trip.", now, arr(prevPub.messages).length + 1)]);
    const pub = core.publicRide(ride, [{ reservationId: resId, seats: resRow.seats, driverSeenAt: now, status: "active" }], msgs);
    pub.updatedAt = now;
    const reqPhone = await tx.get(p.phone(ride.requesterPhoneE164)) || { postsDay: core.utcDay(now), postsToday: 0, activeReservations: 0 };
    reqPhone.activeReservations = core.activeReservations(reqPhone) + 1;
    reqPhone.updatedAt = now;
    const routeTag = shortRoute(ride.from, ride.to);
    const firstName = String(fields.name || "A driver").split(/\s+/)[0];
    let sentAny = false;
    if (canSendBoth(config, platform, now)) {
      bumpSms(config, platform);
      sentAny = true;
      queueText(texts, ride.requesterPhoneE164, "JumpIn: " + firstName + " offered to drive (" + routeTag + "). View: " + manageUrl("ride", ride.rideId, "", "", p.groupId), "CARPOOL_REQUEST_CLAIMED");
    }
    if (canSendBoth(config, platform, now)) {
      bumpSms(config, platform);
      sentAny = true;
      queueText(texts, fields.phone, "JumpIn driving (" + routeTag + "): " + manageUrl("trip", ride.rideId, driverSecret, ride.rideId, p.groupId), "CARPOOL_DRIVER_LINK");
    }
    tx.set(resKey, resRow);
    tx.set(p.ridePrivate(ride.rideId), ride);
    tx.set(p.ridePublic(ride.rideId), sealPublic(pub));
    tx.set(p.phone(ride.requesterPhoneE164), reqPhone);
    await touchAudience(tx, fields.phone, fields.name, "driver", now, p);
    await rememberRide(tx, ride, [resRow], p);
    saveConfig(tx, config, p, sentAny ? platform : null);
    return { ok: true, rideId: ride.rideId, secret: driverSecret, ride: pub, textSent: sentAny, texts: texts };
  }).then(function (result) {
    return withOutbox(result, result.texts, gidOf(input));
  });
}

function updateRideRequest(db, input, now) {
  const seats = Number(input && input.seats);
  if (!Number.isInteger(seats) || seats < 1 || seats > 6) {
    return Promise.resolve({ ok: false, field: "seats", error: "Choose seats from 1 to 6." });
  }
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: false, error: gErr };
    const platform = await loadPlatformConfig(tx, now);
    if (!platform.platformEnabled) return { ok: false, error: platform.maintenanceMessage || "JumpIn is temporarily paused for maintenance." };
    if (!platform.needARideEnabled) return { ok: false, error: "Need a Ride is currently disabled." };
    const config = await loadConfig(tx, now, p);
    if (!config.enabled) return { ok: false, error: "JumpIn is not open yet." };
    const ride = await tx.get(p.ridePrivate(input && input.rideId));
    if (!ride || ride.kind !== "request") return { ok: false, error: "This ride request is not available." };
    if (!input || !core.timingSafeEqual(core.sha256Hex(input.secret || ""), ride.requesterSecretHash || "")) {
      return { ok: false, error: "That manage link is not valid." };
    }
    if (ride.status !== "open" && ride.status !== "pending") return { ok: false, error: "This ride request is no longer open." };
    if (ride.departAt <= now) return { ok: false, error: "This trip has already left." };
    if (seats > config.maxSeats) return { ok: false, field: "seats", error: "Choose seats from 1 to " + config.maxSeats + "." };
    const prevPub = await tx.get(p.ridePublic(ride.rideId)) || core.publicRide(ride, [], []);
    if (seats === (Number(ride.seatsRequested) || 1)) return { ok: true, already: true, ride: prevPub, seatsRequested: seats };
    ride.seatsRequested = seats;
    ride.seatsLeft = seats;
    ride.seatsTotal = seats;
    ride.updatedAt = now;
    prevPub.seatsRequested = seats;
    prevPub.seatsLeft = seats;
    prevPub.seatsTotal = seats;
    prevPub.updatedAt = now;
    tx.set(p.ridePrivate(ride.rideId), ride);
    tx.set(p.ridePublic(ride.rideId), sealPublic(prevPub));
    await rememberRide(tx, ride, [], p);
    return { ok: true, ride: prevPub, seatsRequested: seats };
  });
}

function cancelRideRequest(db, input, now) {
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: false, error: gErr };
    const ride = await tx.get(p.ridePrivate(input && input.rideId));
    if (!ride || ride.kind !== "request") return { ok: false, error: "This ride request is not available." };
    if (!input || !core.timingSafeEqual(core.sha256Hex(input.secret || ""), ride.requesterSecretHash || "")) {
      return { ok: false, error: "That manage link is not valid." };
    }
    if (ride.status === "cancelled") return { ok: true, already: true };
    if (ride.status !== "open" && ride.status !== "pending") return { ok: false, error: GENERIC_LINK };
    ride.status = "cancelled";
    ride.cancelledAt = now;
    ride.seatsLeft = 0;
    ride.updatedAt = now;
    const prevPub = await tx.get(p.ridePublic(ride.rideId)) || { messages: [] };
    prevPub.status = "cancelled";
    prevPub.seatsLeft = 0;
    prevPub.updatedAt = now;
    prevPub.messages = arr(prevPub.messages).concat([core.systemMessage("Ride request cancelled.", now, arr(prevPub.messages).length + 1)]);
    tx.set(p.ridePrivate(ride.rideId), ride);
    tx.set(p.ridePublic(ride.rideId), sealPublic(prevPub));
    await rememberRide(tx, ride, [], p);
    return { ok: true, ride: prevPub };
  });
}

function postRecurringRides(db, input, now, rng) {
  const checked = core.postErrors(input || {});
  if (checked.error) return Promise.resolve({ ok: false, field: checked.field, error: checked.error });
  const fields = checked.value;
  const clock = now || Date.now();
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: false, error: gErr };
    const texts = freshTexts();
    const platform = await loadPlatformConfig(tx, clock);
    const gate = addressGate(await tx.get("carpool_platform/mapbox"), platform);
    if (!platform.platformEnabled) return { ok: false, error: platform.maintenanceMessage || "JumpIn is temporarily paused for maintenance." };
    const config = await loadConfig(tx, clock, p);
    if (!config.enabled) return { ok: false, error: "JumpIn is not open yet." };
    const idemKey = input && input.idempotencyKey ? String(input.idempotencyKey) : "";
    if (idemKey) {
      const existing = await tx.get(p.limit("series_" + idemKey));
      if (existing && existing.expiresAt > clock) {
        return { ok: true, already: true, seriesId: existing.seriesId, rideIds: existing.rideIds, secret: existing.secret, status: existing.status, count: existing.rideIds.length, dates: existing.dates || [], texts: [] };
      }
    }
    const built = core.buildRecurringDates({
      startDate: fields.date,
      time: fields.time,
      timeZone: input.timeZone || "UTC",
      weekdays: input && input.weekdays,
      weeks: input && input.weeks,
      skipDates: input && input.skipDates,
      horizonDays: config.horizonDays,
      nowMs: clock
    });
    if (built.error) return { ok: false, field: "date", error: built.error };
    if (fields.seats > config.maxSeats) return { ok: false, field: "seats", error: "Choose seats from 1 to " + config.maxSeats + "." };
    if (await tx.get(p.block(core.phoneHash16(fields.phone)))) return { ok: false, error: "You can't post a ride right now." };
    const notMember = await memberError(tx, config, fields.phone, p);
    if (notMember) return { ok: false, field: "phone", error: notMember, memberDenied: true, contactEmail: config.contactEmail };
    const phone = await tx.get(p.phone(fields.phone)) || { postsDay: core.utcDay(clock), postsToday: 0, activeReservations: 0 };
    const today = core.postsToday(phone, clock);
    if (today >= config.maxPostsPerPhonePerDay) return { ok: false, error: "You already posted " + config.maxPostsPerPhonePerDay + " trips today." };
    const index = await tx.get(p.broadcastIndex) || { rides: [], audience: [] };
    const seriesId = core.randomId("ser_", rng);
    const secret = core.randomSecret(rng);
    const tokenHash = core.hashSecret(secret);
    const status = config.requireRideApproval ? "pending" : "open";
    const seriesDays = Array.isArray(input && input.weekdays) ? input.weekdays.map(Number) : [];
    const rideIds = [];
    const dates = [];
    const indexRides = arr(index.rides);
    const driverTripCount = Number(phone.completedTrips) || 0;
    const seriesMeters = acceptedDistance(gate, fields.from, fields.to, input && input.distanceProof, clock);
    built.included.forEach(function (occ, idx) {
      const rideId = core.randomId("ride_", rng);
      rideIds.push(rideId);
      dates.push(occ.date);
      const ride = {
        rideId: rideId,
        status: status,
        driverName: fields.name,
        driverPhoneE164: fields.phone,
        driverTokenHash: tokenHash,
        tokenIssuedAt: clock,
        from: fields.from,
        to: fields.to,
        departAt: occ.departAt,
        durationMinutes: fields.durationMinutes,
        timeZone: input.timeZone || "UTC",
        seatsTotal: fields.seats,
        seatsLeft: fields.seats,
        rideCost: fields.rideCost || 0,
        note: fields.note,
        vehicle: fields.vehicle || "",
        driverTripCount: driverTripCount,
        seriesId: seriesId,
        seriesIndex: idx + 1,
        seriesTotal: built.included.length,
        seriesDays: seriesDays,
        smsSent: idx === 0 ? 1 : 0,
        activeReservationDocIds: [],
        createdAt: clock,
        cancelledAt: null,
        completedAt: null
      };
      if (seriesMeters) ride.distanceMeters = seriesMeters;
      const pub = core.publicRide(ride, [], [core.systemMessage("Trip posted.", clock, 1)]);
      pub.updatedAt = clock;
      tx.set(p.ridePrivate(rideId), ride);
      tx.set(p.ridePublic(rideId), sealPublic(pub));
      indexRides.push({
        rideId: rideId,
        kind: "offer",
        status: status,
        departAt: occ.departAt,
        driverName: fields.name,
        phoneLast4: core.last4(fields.phone),
        driverPhoneE164: fields.phone,
        requesterName: "",
        requesterPhoneE164: "",
        seatsRequested: 0,
        from: fields.from,
        to: fields.to,
        note: fields.note,
        seatsLeft: fields.seats,
        seatsTotal: fields.seats,
        timeZone: input.timeZone || "UTC",
        riders: []
      });
    });
    tx.set(p.series(seriesId), {
      seriesId: seriesId,
      groupId: p.groupId,
      driverPhoneHash: core.phoneHash16(fields.phone),
      driverTokenHash: tokenHash,
      rideIds: rideIds,
      dates: dates,
      from: fields.from,
      to: fields.to,
      time: fields.time,
      timeZone: input.timeZone || "UTC",
      createdAt: clock,
      status: "active"
    });
    tx.set(p.broadcastIndex, { rides: indexRides, audience: arr(index.audience) });
    await touchAudience(tx, fields.phone, fields.name, "driver", clock, p);
    const sent = canSendBoth(config, platform, clock);
    if (sent) {
      bumpSms(config, platform);
      const routeTag = shortRoute(fields.from, fields.to);
      const firstId = rideIds[0];
      const body = status === "pending"
        ? "JumpIn pending " + built.included.length + " rides (" + routeTag + "): " + manageUrl("trip", firstId, secret, firstId, p.groupId)
        : "JumpIn posted " + built.included.length + " rides (" + routeTag + "): " + manageUrl("trip", firstId, secret, firstId, p.groupId);
      queueText(texts, fields.phone, body, "CARPOOL_DRIVER_LINK");
    }
    phone.postsDay = core.utcDay(clock);
    phone.postsToday = today + 1;
    phone.updatedAt = clock;
    tx.set(p.phone(fields.phone), phone);
    if (idemKey) {
      tx.set(p.limit("series_" + idemKey), {
        seriesId: seriesId,
        rideIds: rideIds,
        dates: dates,
        secret: secret,
        status: status,
        expiresAt: clock + core.IDEMPOTENCY_MS
      });
    }
    saveConfig(tx, config, p, sent ? platform : null);
    return {
      ok: true,
      seriesId: seriesId,
      rideIds: rideIds,
      secret: secret,
      status: status,
      count: built.included.length,
      dates: dates,
      textSent: sent,
      texts: texts,
      error: sent ? "" : "Trips posted on this browser. Text could not be sent right now."
    };
  }).then(function (result) {
    return withOutbox(result, result.texts, gidOf(input));
  });
}

function cancelSeries(db, input, now) {
  const clock = now || Date.now();
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const gErr = await groupAccessError(tx, p);
    if (gErr) return { ok: false, error: gErr };
    const texts = freshTexts();
    const platform = await loadPlatformConfig(tx, clock);
    const config = await loadConfig(tx, clock, p);
    const series = await tx.get(p.series(input && input.seriesId));
    if (!series || !assertSecret(input && input.secret, series.driverTokenHash)) return { ok: false, error: GENERIC_LINK };
    if (series.status === "cancelled") return { ok: true, already: true, cancelledCount: 0, texts: [] };
    const index = await tx.get(p.broadcastIndex) || { rides: [], audience: [] };
    const rideIds = arr(series.rideIds);
    const targets = [];
    const riderPhones = {};
    const phoneDocs = {};
    for (let i = 0; i < rideIds.length; i++) {
      const ride = await tx.get(p.ridePrivate(rideIds[i]));
      if (!ride || (ride.status !== "open" && ride.status !== "pending") || ride.departAt <= clock) continue;
      const pub = await tx.get(p.ridePublic(ride.rideId)) || core.publicRide(ride, [], []);
      const keys = arr(ride.activeReservationDocIds);
      const activeRes = [];
      for (let k = 0; k < keys.length; k++) {
        const res = await tx.get(keys[k]);
        if (!res || res.status !== "active") continue;
        activeRes.push({ key: keys[k], doc: res });
        if (res.phoneE164) {
          riderPhones[res.phoneE164] = true;
          if (!phoneDocs[res.phoneE164]) phoneDocs[res.phoneE164] = await tx.get(p.phone(res.phoneE164)) || { activeReservations: 0 };
        }
      }
      targets.push({ ride: ride, pub: pub, activeRes: activeRes });
    }
    const cancelledMap = {};
    targets.forEach(function (t) {
      cancelledMap[t.ride.rideId] = true;
      t.ride.status = "cancelled";
      t.ride.cancelledAt = clock;
      t.ride.seatsLeft = 0;
      t.ride.updatedAt = clock;
      t.pub.status = "cancelled";
      t.pub.seatsLeft = 0;
      t.pub.riders = [];
      t.pub.updatedAt = clock;
      t.pub.messages = arr(t.pub.messages).concat([core.systemMessage("Trip cancelled.", clock, arr(t.pub.messages).length + 1)]);
      t.activeRes.forEach(function (r) {
        r.doc.status = "cancelled";
        r.doc.cancelledAt = clock;
        tx.set(r.key, r.doc);
        if (r.doc.phoneE164 && phoneDocs[r.doc.phoneE164]) {
          phoneDocs[r.doc.phoneE164].activeReservations = Math.max(0, core.activeReservations(phoneDocs[r.doc.phoneE164]) - 1);
        }
      });
      tx.set(p.ridePrivate(t.ride.rideId), t.ride);
      tx.set(p.ridePublic(t.ride.rideId), sealPublic(t.pub));
    });
    Object.keys(phoneDocs).forEach(function (ph) { tx.set(p.phone(ph), phoneDocs[ph]); });
    Object.keys(riderPhones).forEach(function (ph) {
      if (canSendBoth(config, platform, clock)) {
        bumpSms(config, platform);
        queueText(texts, ph, "JumpIn series cancelled (" + shortRoute(series.from, series.to) + ").", "CARPOOL_TRIP_CANCELLED");
      }
    });
    const idxRides = arr(index.rides);
    idxRides.forEach(function (row) { if (cancelledMap[row.rideId]) { row.status = "cancelled"; row.seatsLeft = 0; row.riders = []; } });
    tx.set(p.broadcastIndex, { rides: idxRides, audience: arr(index.audience) });
    series.status = "cancelled";
    series.cancelledAt = clock;
    tx.set(p.series(series.seriesId), series);
    if (texts.length) saveConfig(tx, config, p, platform);
    return { ok: true, cancelledCount: targets.length, texts: texts };
  }).then(function (result) {
    return withOutbox(result, result.texts, gidOf(input));
  });
}

function rideRoster(db, input) {
  const rideId = input && input.rideId;
  if (!rideId || !input.secret) return Promise.resolve({ ok: false, error: GENERIC_LINK });
  return db.runTransaction(async function (tx) {
    const p = pathsFor(gidOf(input));
    const ride = await tx.get(p.ridePrivate(rideId));
    if (!ride) return { ok: false, error: GENERIC_LINK };
    const pub = await tx.get(p.ridePublic(ride.rideId)) || {};
    const seen = {};
    arr(pub.riders).forEach(function (row) {
      if (row && row.reservationId) seen[row.reservationId] = row.driverSeenAt || 0;
    });
    const keys = arr(ride.activeReservationDocIds);
    const loaded = [];
    for (let i = 0; i < keys.length; i++) {
      const row = await tx.get(keys[i]);
      if (row && row.status === "active") loaded.push(row);
    }
    function view(row) {
      return {
        reservationId: row.reservationId,
        name: row.name || "Passenger",
        seats: Number(row.seats) || 1,
        dropoff: row.dropoff || "",
        driverSeenAt: seen[row.reservationId] || 0,
        status: "active"
      };
    }
    if (assertSecret(input.secret, ride.driverTokenHash)) {
      return { ok: true, role: "driver", riders: loaded.map(view) };
    }
    const mine = [];
    for (let i = 0; i < loaded.length; i++) {
      if (assertSecret(input.secret, loaded[i].tokenHash)) mine.push(view(loaded[i]));
    }
    if (!mine.length) return { ok: false, error: GENERIC_LINK };
    return { ok: true, role: "rider", riders: mine };
  });
}

function scrubStoredPublicRiders(db) {
  return db.runTransaction(async function (tx) {
    const groups = [{ groupId: "default" }];
    const gi = await tx.get("carpool_platform/groups_index") || { groups: [] };
    arr(gi.groups).forEach(function (group) {
      if (group && group.groupId) groups.push(group);
    });
    const pending = [];
    for (let g = 0; g < groups.length; g++) {
      const p = pathsFor(groups[g].groupId);
      const index = await tx.get(p.broadcastIndex) || { rides: [] };
      const rides = arr(index.rides);
      for (let i = 0; i < rides.length; i++) {
        const id = rides[i] && rides[i].rideId;
        if (!id) continue;
        pending.push({ path: p, id: id, pub: await tx.get(p.ridePublic(id)) });
      }
    }
    let changed = 0;
    for (let i = 0; i < pending.length; i++) {
      const item = pending[i];
      if (!needsPublicSeal(item.pub)) continue;
      sealPublic(item.pub);
      tx.set(item.path.ridePublic(item.id), item.pub);
      changed += 1;
    }
    return { ok: true, changed: changed };
  });
}

module.exports = {
  SUPERADMIN_EMAIL: SUPERADMIN_EMAIL,
  PLATFORM_SUPPORT_NOTE: PLATFORM_SUPPORT_NOTE,
  GENERIC_LINK: GENERIC_LINK,
  createMemoryDb: createMemoryDb,
  postRide: postRide,
  postRecurringRides: postRecurringRides,
  cancelSeries: cancelSeries,
  postRideRequest: postRideRequest,
  claimRideRequest: claimRideRequest,
  updateRideRequest: updateRideRequest,
  cancelRideRequest: cancelRideRequest,
  reserveSeat: reserveSeat,
  updateSeat: updateSeat,
  cancelSeat: cancelSeat,
  joinWaitlist: joinWaitlist,
  removeRider: removeRider,
  cancelTrip: cancelTrip,
  editRide: editRide,
  completeTrip: completeTrip,
  ackRider: ackRider,
  rideRoster: rideRoster,
  scrubStoredPublicRiders: scrubStoredPublicRiders,
  postMessage: postMessage,
  sendManageLink: sendManageLink,
  reviewRide: reviewRide,
  adminCancelTrip: adminCancelTrip,
  setPosting: setPosting,
  setMembers: setMembers,
  saveAdminConfig: saveAdminConfig,
  purgeData: purgeData,
  listAdmin: listAdmin,
  broadcast: broadcast,
  broadcastPlan: broadcastPlan,
  completeDue: completeDue,
  retainTrips: retainTrips,
  markOptOut: markOptOut,
  manageUrl: manageUrl,
  createGroup: createGroup,
  listGroups: listGroups,
  reviewGroup: reviewGroup,
  savePlatformConfig: savePlatformConfig,
  searchMembers: searchMembers,
  suggestAddress: suggestAddress,
  suggestionLabel: suggestionLabel,
  suggestFocus: suggestFocus,
  keepStoreHit: keepStoreHit,
  measureRoute: measureRoute,
  mapboxMeasure: mapboxMeasure
};
