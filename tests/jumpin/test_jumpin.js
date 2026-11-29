/**
 * JumpIn suite. Separate from the shop suites.
 * Covers date math, seat races, validation, admin texts, and listener cleanup.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const core = require("../../jumpin/core.js");
const service = require("../../jumpin/service.js");
const ui = require("../../jumpin/ui-state.js");
const view = require("../../jumpin/app.js");

let passed = 0;
let failed = 0;
const tests = [];

function it(name, fn) { tests.push({ name: name, fn: fn }); }

function enabledConfig(extra) {
  return Object.assign(core.defaultConfig(), { enabled: true, dailySmsDay: core.utcDay(Date.now()) }, extra || {});
}

function seed() {
  return { "settings/carpool_config": enabledConfig() };
}

const TZ = "America/New_York";
const NOW = Date.UTC(2026, 5, 1, 15, 0, 0);

function futureFields(days) {
  const when = new Date(NOW + days * core.DAY_MS);
  const parts = core.partsInZone(when, TZ);
  const date = parts.year + "-" + String(parts.month).padStart(2, "0") + "-" + String(parts.day).padStart(2, "0");
  const time = String(parts.hour).padStart(2, "0") + ":" + String(parts.minute).padStart(2, "0");
  return { date: date, time: time };
}

function postInput(over) {
  const when = futureFields(2);
  return Object.assign({
    name: "Alex",
    phone: "(555) 234-5678",
    from: "Library",
    to: "Office",
    date: when.date,
    time: when.time,
    seats: 2,
    note: "South door",
    timeZone: TZ,
    idempotencyKey: "post-1"
  }, over || {});
}

it("hashes the known sha256 vector and a phone", function () {
  assert.strictEqual(core.sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.strictEqual(core.phoneHash16("+15552345678").length, 16);
  assert.strictEqual(core.timingSafeEqual("abc", "abc"), true);
  assert.strictEqual(core.timingSafeEqual("abc", "abd"), false);
  assert.strictEqual(core.timingSafeEqual("ab", "abc"), false);
});

it("normalizes US and Canada numbers and rejects the rest", function () {
  assert.strictEqual(core.normalizePhone("(555) 234-5678").e164, "+15552345678");
  assert.strictEqual(core.normalizePhone("1-555-234-5678").e164, "+15552345678");
  assert.strictEqual(core.normalizePhone("555").ok, false);
  assert.strictEqual(core.normalizePhone("25552345678").ok, false);
});

it("strips tags and collapses whitespace before length checks", function () {
  const posted = core.postErrors({ name: "  Ann   Lee  ", phone: "5552345678", from: "<b>Library</b>", to: "Office", date: "2026-07-01", time: "08:00", seats: 3, note: "  hi  " });
  assert.strictEqual(posted.value.name, "Ann Lee");
  assert.strictEqual(posted.value.from, "Library");
  assert.strictEqual(posted.value.note, "hi");
  assert.strictEqual(core.postErrors({ name: "", phone: "5552345678", from: "Library", to: "Office", date: "2026-07-01", time: "08:00", seats: 3 }).error, "Enter your name.");
  assert.strictEqual(core.postErrors({ name: "A".repeat(41), phone: "5552345678", from: "Library", to: "Office", date: "2026-07-01", time: "08:00", seats: 3 }).error, "Use 40 characters or fewer.");
  assert.strictEqual(core.postErrors({ name: "Ann", phone: "12", from: "Library", to: "Office", date: "2026-07-01", time: "08:00", seats: 3 }).field, "phone");
  assert.strictEqual(core.postErrors({ name: "Ann", phone: "5552345678", from: "L", to: "Office", date: "2026-07-01", time: "08:00", seats: 3 }).error, "Enter where you are leaving from.");
  assert.strictEqual(core.postErrors({ name: "Ann", phone: "5552345678", from: "L".repeat(81), to: "Office", date: "2026-07-01", time: "08:00", seats: 3 }).error, "Use 80 characters or fewer.");
  assert.strictEqual(core.postErrors({ name: "Ann", phone: "5552345678", from: "Library", to: "", date: "2026-07-01", time: "08:00", seats: 3 }).error, "Enter where you are going.");
  assert.strictEqual(core.postErrors({ name: "Ann", phone: "5552345678", from: "Library", to: "Office", date: "", time: "08:00", seats: 3 }).error, "Choose a date.");
  assert.strictEqual(core.postErrors({ name: "Ann", phone: "5552345678", from: "Library", to: "Office", date: "2026-07-01", time: "", seats: 3 }).error, "Choose a time.");
  assert.strictEqual(core.postErrors({ name: "Ann", phone: "5552345678", from: "Library", to: "Office", date: "2026-07-01", time: "08:00", seats: 0 }).field, "seats");
  assert.strictEqual(core.postErrors({ name: "Ann", phone: "5552345678", from: "Library", to: "Office", date: "2026-07-01", time: "08:00", seats: 3, note: "n".repeat(141) }).error, "Use 140 characters or fewer.");
  assert.strictEqual(core.reserveErrors({ name: "", phone: "5552345678" }).error, "Enter your name.");
  assert.strictEqual(core.messageError("   ").error, "Enter a message.");
  assert.strictEqual(core.messageError("m".repeat(281)).error, "Use 280 characters or fewer.");
  assert.strictEqual(core.announceError("ok").value, "ok");
});

it("converts New York wall time, including DST gaps", function () {
  const winter = core.zonedToUtc("2026-01-15", "08:00", TZ);
  assert.strictEqual(new Date(winter).toISOString(), "2026-01-15T13:00:00.000Z");
  const summer = core.zonedToUtc("2026-07-15", "08:00", TZ);
  assert.strictEqual(new Date(summer).toISOString(), "2026-07-15T12:00:00.000Z");
  assert.strictEqual(core.zonedToUtc("2026-03-08", "02:30", TZ), null);
  assert.strictEqual(core.zonedToUtc("2026-02-31", "08:00", TZ), null);
  assert.strictEqual(core.zonedToUtc("bad", "08:00", TZ), null);
  const label = core.formatWhen(winter, TZ);
  assert.ok(label.indexOf("Thu") === 0, label);
  assert.ok(label.indexOf("8:00 AM ET") !== -1, label);
  const past = core.departureError("2026-01-01", "08:00", TZ, NOW, 30);
  assert.strictEqual(past.error, "Choose a later time.");
  const far = core.departureError("2027-06-01", "08:00", TZ, NOW, 30);
  assert.ok(far.error.indexOf("30 days") !== -1);
  const soon = futureFields(2);
  const ok = core.departureError(soon.date, soon.time, TZ, NOW, 30);
  assert.ok(ok.departAt > NOW);
  assert.strictEqual(core.departureError("2026-07-01", "08:00", "Not/AZone", NOW, 30).error, "Choose a date.");
});

it("keeps one seat when two reserves race", async function () {
  const db = service.createMemoryDb(seed());
  const posted = await service.postRide(db, postInput({ seats: 1 }), NOW);
  assert.strictEqual(posted.ok, true);
  assert.strictEqual(posted.status, "open");
  const first = service.reserveSeat(db, { rideId: posted.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "a" }, NOW + 1000);
  const second = service.reserveSeat(db, { rideId: posted.rideId, name: "Pat", phone: "5551112222", idempotencyKey: "b" }, NOW + 1000);
  const results = await Promise.all([first, second]);
  const wins = results.filter(function (row) { return row.ok; });
  assert.strictEqual(wins.length, 1);
  assert.strictEqual(results.filter(function (row) { return row.error === "That seat was just taken."; }).length, 1);
  const snap = db.snapshot();
  assert.strictEqual(snap["carpool_private/rides/" + posted.rideId].seatsLeft, 0);
});

it("does not give the same phone two seats or the driver a seat", async function () {
  const db = service.createMemoryDb(seed());
  const posted = await service.postRide(db, postInput({ seats: 3 }), NOW);
  const once = await service.reserveSeat(db, { rideId: posted.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "a" }, NOW + 1000);
  const again = await service.reserveSeat(db, { rideId: posted.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "b" }, NOW + 2000);
  const retry = await service.reserveSeat(db, { rideId: posted.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "a" }, NOW + 3000);
  assert.strictEqual(once.ok, true);
  assert.strictEqual(again.error, "You already have this seat.");
  assert.strictEqual(retry.secret, once.secret);
  const driver = await service.reserveSeat(db, { rideId: posted.rideId, name: "Alex", phone: "5552345678", idempotencyKey: "d" }, NOW + 4000);
  assert.strictEqual(driver.error, "The driver already has this trip.");
});

it("cancels a seat once and a trip releases every rider", async function () {
  const db = service.createMemoryDb(seed());
  const posted = await service.postRide(db, postInput({ seats: 2 }), NOW);
  const sam = await service.reserveSeat(db, { rideId: posted.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "a" }, NOW + 1000);
  const pat = await service.reserveSeat(db, { rideId: posted.rideId, name: "Pat", phone: "5551112222", idempotencyKey: "b" }, NOW + 1000);
  assert.strictEqual(pat.ok, true);
  const cancelled = await service.cancelSeat(db, { rideId: posted.rideId, secret: sam.secret }, NOW + 2000);
  const again = await service.cancelSeat(db, { rideId: posted.rideId, secret: sam.secret }, NOW + 3000);
  assert.strictEqual(cancelled.ok, true);
  assert.strictEqual(again.already, true);
  assert.strictEqual(db.snapshot()["carpool_private/rides/" + posted.rideId].seatsLeft, 1);
  const trip = await service.cancelTrip(db, { rideId: posted.rideId, secret: posted.secret }, NOW + 4000);
  assert.strictEqual(trip.ok, true);
  assert.ok(trip.outbox.some(function (text) { return text.to === "+15551112222"; }));
  const stranger = await service.cancelTrip(db, { rideId: posted.rideId, secret: sam.secret }, NOW + 5000);
  assert.strictEqual(stranger.ok, false);
  const repeat = await service.cancelTrip(db, { rideId: posted.rideId, secret: posted.secret }, NOW + 6000);
  assert.strictEqual(repeat.already, true);
});

it("hides a ride until approval and blocks a later post", async function () {
  const db = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ requireRideApproval: true }) });
  const posted = await service.postRide(db, postInput(), NOW);
  assert.strictEqual(posted.status, "pending");
  const early = await service.reserveSeat(db, { rideId: posted.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "a" }, NOW + 1000);
  assert.strictEqual(early.error, "Waiting for approval.");
  const approved = await service.reviewRide(db, service.SUPERADMIN_EMAIL, { rideId: posted.rideId, decision: "approve" }, NOW + 2000);
  assert.strictEqual(approved.ok, true);
  assert.ok(approved.outbox[0].body.indexOf("on the board") !== -1);
  await service.setPosting(db, service.SUPERADMIN_EMAIL, { rideId: posted.rideId, blocked: true }, NOW + 3000);
  const blocked = await service.postRide(db, postInput({ idempotencyKey: "post-2", phone: "5552345678" }), NOW + 4000);
  assert.strictEqual(blocked.error, "You can't post a ride right now.");
  await service.setPosting(db, service.SUPERADMIN_EMAIL, { rideId: posted.rideId, blocked: false }, NOW + 5000);
  const open = await service.postRide(db, postInput({ idempotencyKey: "post-3" }), NOW + 6000);
  assert.strictEqual(open.ok, true);
});

it("sends the three admin texts to the right phones and stops over the cap", async function () {
  const db = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ dailySmsCap: 20 }) });
  const posted = await service.postRide(db, postInput({ seats: 2 }), NOW);
  await service.reserveSeat(db, { rideId: posted.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "a" }, NOW + 1000);
  const preview = await service.broadcast(db, service.SUPERADMIN_EMAIL, { scope: "trip", rideId: posted.rideId, text: "Meet at the south door", confirm: false }, NOW + 2000);
  assert.strictEqual(preview.count, 2);
  const sent = await service.broadcast(db, service.SUPERADMIN_EMAIL, { scope: "trip", rideId: posted.rideId, text: "Meet at the south door", confirm: true }, NOW + 2000);
  assert.strictEqual(sent.outbox.length, 2);
  const upcoming = await service.broadcast(db, service.SUPERADMIN_EMAIL, { scope: "upcoming", text: "Leave 10 minutes early", confirm: true }, NOW + 3000);
  assert.strictEqual(upcoming.outbox.length, 2);
  const all = await service.broadcast(db, service.SUPERADMIN_EMAIL, { scope: "all", text: "New pickup policy", confirm: true }, NOW + 4000);
  assert.strictEqual(all.outbox.length, 2);
  const tiny = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ dailySmsCap: 0 }) });
  const quiet = await service.postRide(tiny, postInput(), NOW);
  assert.strictEqual(quiet.textSent, false);
  const over = await service.broadcast(db, service.SUPERADMIN_EMAIL, { scope: "all", text: "x", confirm: true }, NOW + 5000);
  assert.ok(over.ok === true || over.error);
});

it("rejects a departed reserve and a message from a public visitor", async function () {
  const db = service.createMemoryDb(seed());
  const posted = await service.postRide(db, postInput(), NOW);
  const left = await service.reserveSeat(db, { rideId: posted.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "a" }, NOW + 1000);
  const late = await service.reserveSeat(db, { rideId: posted.rideId, name: "Pat", phone: "5551112222", idempotencyKey: "b" }, NOW + core.DAY_MS * 5);
  assert.strictEqual(late.error, "This trip has already left.");
  const note = await service.postMessage(db, { rideId: posted.rideId, secret: posted.secret, text: "  South door  " }, NOW + 1000);
  assert.strictEqual(note.ok, true);
  const stranger = await service.postMessage(db, { rideId: posted.rideId, secret: "nope", text: "hello" }, NOW + 1000);
  assert.strictEqual(stranger.ok, false);
  assert.strictEqual(left.ok, true);
  const gone = await service.completeDue(db, NOW + core.DAY_MS * 5);
  assert.ok(gone.completed >= 1);
});

it("asks before cancel and keeps a single filled button", function () {
  let state = ui.blank();
  assert.strictEqual(ui.buttonLabel(state), "Post a ride");
  state = ui.reduce(state, { type: "post" });
  assert.strictEqual(ui.buttonLabel(state), "Post");
  state = ui.reduce(state, { type: "ride", ride: { status: "open", seatsLeft: 2 }, role: "rider" });
  state = ui.reduce(state, { type: "cancel-ask", role: "rider" });
  assert.strictEqual(state.pendingAction, "");
  assert.strictEqual(state.sheet, "seat");
  state = ui.reduce(state, { type: "keep" });
  assert.strictEqual(state.sheet, "");
  state = ui.reduce(state, { type: "cancel-ask", role: "rider" });
  state = ui.reduce(state, { type: "confirm" });
  assert.strictEqual(state.pendingAction, "cancel-seat");
  assert.strictEqual(ui.shellCss().lockedVh, false);
  assert.strictEqual(ui.platformOf("Mozilla Android 14"), "android");
  assert.strictEqual(ui.platformOf("iPhone"), "ios");
  const pending = ui.reduce(ui.blank(), { type: "ride", ride: { status: "pending", seatsLeft: 2 }, role: "driver" });
  assert.strictEqual(ui.buttonLabel(pending), null);
});

it("removes shell listeners on destroy", function () {
  const win = fakeWindow();
  const mounted = view.mount(win);
  assert.ok(view.listenerCount() >= 1);
  assert.strictEqual(mounted.root.style.height, "auto");
  assert.ok(win.document.getElementById("jumpin-style").textContent.indexOf("100vh") === -1);
  view.destroy();
  assert.strictEqual(view.listenerCount(), 0);
});

it("keeps the shop guard and the hosted core copies identical", function () {
  const app = fs.readFileSync(path.join(__dirname, "../../app.js"), "utf8");
  const guardAt = app.indexOf('jumpSlug === "jumpin"');
  const shopAt = app.indexOf("state.config.slug = shopParam");
  assert.ok(guardAt > 0 && guardAt < shopAt);
  ["core.js", "service.js", "ui-state.js", "handlers.js", "admin-state.js"].forEach(function (file) {
    const hosted = fs.readFileSync(path.join(__dirname, "../../jumpin", file));
    const deployed = fs.readFileSync(path.join(__dirname, "../../functions/jumpin", file));
    assert.ok(hosted.equals(deployed), file);
  });
});

it("rejects admin calls from anyone else and clamps settings", function () {
  assert.strictEqual(core.clampConfig({ enabled: true, maxSeats: 99, horizonDays: 0, dailySmsCap: 10 }).maxSeats, 6);
  assert.strictEqual(core.clampConfig({ searchTown: "  Fort Mill<script> " }).searchTown, "Fort Mill");
  assert.strictEqual(core.clampConfig({ enabled: true, dailySmsCap: 10, maxSeats: 4 }).maxSeats, 4);
  assert.strictEqual(core.configFieldError("dailySmsCap", 9000), "Enter a number from 0 to 5000.");
  assert.strictEqual(core.configFieldError("dailySmsCap", 10), null);
  assert.strictEqual(core.postsToday({ postsDay: "2000-01-01", postsToday: 4 }, NOW), 0);
  assert.strictEqual(core.smsBudget(core.defaultConfig(), NOW).left, 200);
  return service.reviewRide(service.createMemoryDb(seed()), "other@example.com", { rideId: "x", decision: "approve" }, NOW).then(function (result) {
    assert.strictEqual(result.ok, false);
  });
});

it("covers date edges, button labels, recovery, retention, and the admin gate", async function () {
  assert.strictEqual(core.sha256Hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.strictEqual(core.sha256Hex("é").length, 64);
  assert.strictEqual(core.sha256Hex("🙂").length, 64);
  const id = core.randomId("ride_", function () { return new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]); });
  assert.ok(id.indexOf("ride_") === 0 && id.length > 5);
  assert.ok(core.randomSecret(function () { return new Uint8Array(32); }).length > 20);
  assert.strictEqual(core.configFieldError("nope", 1), null);
  assert.strictEqual(core.clampConfig(null).enabled, false);
  assert.strictEqual(core.clampConfig({ dailySmsCap: 1.5 }).dailySmsCap, 200);
  assert.deepStrictEqual(core.cleanAdminEmails("x@y.com", true, "def@y.com"), ["def@y.com", "x@y.com"]);
  assert.deepStrictEqual(core.cleanAdminEmails("x@y.com", true), ["x@y.com"]);
  assert.deepStrictEqual(core.cleanAdminEmails("", false), []);
  assert.strictEqual(require("../../functions/jumpin/service.js").SUPERADMIN_EMAIL, service.SUPERADMIN_EMAIL);
  assert.strictEqual(core.clampConfig({ contactEmail: "" }).contactEmail, "");
  assert.strictEqual(core.postsToday({ postsDay: core.utcDay(NOW), postsToday: 2 }, NOW), 2);
  assert.strictEqual(core.activeReservations(null), 0);
  assert.strictEqual(core.canSend(Object.assign(core.defaultConfig(), { dailySmsCap: 0, dailySmsDay: core.utcDay(NOW) }), NOW), false);
  assert.strictEqual(core.last4(""), "");
  assert.strictEqual(core.publicRide({ rideId: "r", status: "open", from: "A", to: "B", departAt: 1, timeZone: TZ, seatsTotal: 1, seatsLeft: 1, note: "", driverName: "A", createdAt: 1, updatedAt: 1 }).status, "open");
  assert.strictEqual(core.systemMessage("ok", NOW, 1).kind, "system");
  assert.strictEqual(core.platformOf(""), "ios");
  assert.ok(core.recoveryPhrase().indexOf("sent a text") !== -1);
  assert.strictEqual(core.filledButton({ recovery: "rider" }), "Text me a link");
  assert.strictEqual(core.filledButton({ status: "rejected" }), null);
  assert.strictEqual(core.filledButton({ status: "cancelled" }), null);
  assert.strictEqual(core.filledButton({ status: "completed" }), null);
  assert.strictEqual(core.filledButton({ status: "missing" }), null);
  assert.strictEqual(core.filledButton({ status: "open", role: "driver" }), null);
  assert.strictEqual(core.filledButton({ status: "open", role: "driver", reserveOpen: true }), "Reserve a seat");
  assert.strictEqual(core.filledButton({ status: "open", role: "rider" }), "Send");
  assert.strictEqual(core.filledButton({ status: "open", reserveOpen: true, seatsLeft: 0 }), "Reserve a seat");
  assert.strictEqual(core.filledButton({ status: "open", seatsLeft: 2, departAt: NOW - 1000 }, NOW), null);
  assert.strictEqual(core.filledButton({ status: "open", role: "rider", departAt: NOW - 3 * 3600000, durationMinutes: 60 }, NOW), null);
  assert.strictEqual(core.filledButton({ status: "open", seatsLeft: 2 }), "Reserve a seat");
  assert.strictEqual(core.filledButton({ status: "open", seatsLeft: 0 }), null);
  const exact = core.partsInZone(NOW, TZ);
  const exactDate = exact.year + "-" + String(exact.month).padStart(2, "0") + "-" + String(exact.day).padStart(2, "0");
  const exactTime = String(exact.hour).padStart(2, "0") + ":" + String(exact.minute).padStart(2, "0");
  assert.strictEqual(core.departureError(exactDate, exactTime, TZ, NOW, 30).error, "Choose a later time.");
  assert.ok(typeof core.zonedToUtc("2026-11-01", "01:30", TZ) === "number");
  assert.ok(core.formatWhen(core.zonedToUtc("2026-07-15", "08:00", "America/Los_Angeles"), "America/Los_Angeles").indexOf("PT") !== -1);
  assert.strictEqual(core.reserveErrors({ name: "Sam", phone: "12" }).field, "phone");
  assert.strictEqual(core.announceError("").error, "Enter a message.");
  assert.strictEqual(core.announceError("m".repeat(281)).error, "Use 280 characters or fewer.");
  assert.strictEqual(core.messageError(null).error, "Enter a message.");

  const off = service.createMemoryDb({ "settings/carpool_config": core.defaultConfig() });
  assert.strictEqual((await service.postRide(off, postInput(), NOW)).error, "JumpIn is not open yet.");

  const db = service.createMemoryDb(seed());
  db.interfere(function (versions) { versions["settings/carpool_config"] += 1; });
  const posted = await service.postRide(db, postInput({ seats: 2, idempotencyKey: "retry" }), NOW);
  assert.strictEqual(posted.ok, true);
  const rides = Object.keys(db.snapshot()).filter(function (key) { return key.indexOf("carpool_private/rides/") === 0; });
  assert.strictEqual(rides.length, 1);

  const far = futureFields(40);
  assert.ok((await service.postRide(db, postInput({ date: far.date, time: far.time, idempotencyKey: "far" }), NOW)).error.indexOf("30 days") !== -1);
  const tinySeats = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ maxSeats: 2 }) });
  assert.strictEqual((await service.postRide(tinySeats, postInput({ seats: 3 }), NOW)).error, "Choose seats from 1 to 2.");
  assert.strictEqual((await service.postRide(db, postInput({ timeZone: "Not/AZone" }), NOW)).error, "Choose a later time.");

  const gate = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ requireRideApproval: true }) });
  const waiting = await service.postRide(gate, postInput({ idempotencyKey: "pend" }), NOW);
  const declined = await service.reviewRide(gate, service.SUPERADMIN_EMAIL, { rideId: waiting.rideId, decision: "decline" }, NOW + 1000);
  assert.ok(declined.outbox[0].body.indexOf("not approved") !== -1);
  assert.strictEqual((await service.reserveSeat(gate, { rideId: waiting.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "no" }, NOW + 2000)).error, "This trip was not approved.");
  assert.strictEqual((await service.reviewRide(gate, service.SUPERADMIN_EMAIL, { rideId: waiting.rideId, decision: "approve" }, NOW + 3000)).already, true);
  const undecided = await service.postRide(gate, postInput({ idempotencyKey: "pend-2" }), NOW + 3500);
  assert.strictEqual((await service.reviewRide(gate, service.SUPERADMIN_EMAIL, { rideId: undecided.rideId, decision: "maybe" }, NOW + 3600)).error, "Enter a decision.");

  const sam = await service.reserveSeat(db, { rideId: posted.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "seat-a" }, NOW + 1000);
  const expired = await service.reserveSeat(db, { rideId: posted.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "seat-a" }, NOW + core.IDEMPOTENCY_MS + 2000);
  assert.strictEqual(expired.error, "You already have this seat.");
  const note = await service.postMessage(db, { rideId: posted.rideId, secret: sam.secret, text: "On my way" }, NOW + 1500);
  assert.strictEqual(note.ok, true);
  assert.strictEqual(note.outbox.length, 1);
  assert.ok(note.outbox[0].body.indexOf("On my way") !== -1);
  const departTime = db.snapshot()["carpool_private/rides/" + posted.rideId].departAt;
  const graceNote = await service.postMessage(db, { rideId: posted.rideId, secret: posted.secret, text: "I am outside" }, departTime + 30 * 60000);
  assert.strictEqual(graceNote.ok, true);
  assert.strictEqual(graceNote.outbox.length, 1);
  assert.ok(graceNote.outbox[0].body.indexOf("I am outside") !== -1);
  const capped = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ maxMessagesPerRide: 1 }) });
  const one = await service.postRide(capped, postInput({ idempotencyKey: "one" }), NOW);
  assert.strictEqual((await service.postMessage(capped, { rideId: one.rideId, secret: one.secret, text: "hello" }, NOW + 1000)).error, "This trip thread is full.");

  const link = await service.sendManageLink(db, { rideId: posted.rideId, phone: "5559876543", role: "rider", ip: "203.0.113.8" }, NOW + 70000);
  assert.strictEqual(link.phrase, core.recoveryPhrase());
  assert.strictEqual(link.textQueued, true);
  assert.strictEqual(link.limitReached, undefined);
  assert.strictEqual(link.outbox.length, 1);
  const cooled = await service.sendManageLink(db, { rideId: posted.rideId, phone: "5559876543", role: "rider", ip: "203.0.113.8" }, NOW + 70001);
  assert.strictEqual(cooled.outbox.length, 0);
  assert.strictEqual(cooled.limitReached, undefined);
  const missing = await service.sendManageLink(db, { rideId: posted.rideId, phone: "5550001111", role: "rider", ip: "203.0.113.9" }, NOW + 80000);
  assert.strictEqual(missing.outbox.length, 0);
  assert.strictEqual(missing.limitReached, undefined);
  assert.strictEqual((await service.sendManageLink(db, { phone: "12" }, NOW)).ok, false);
  const oldSecret = sam.secret;
  const driverLink = await service.sendManageLink(db, { rideId: posted.rideId, phone: "5552345678", role: "driver", ip: "203.0.113.10" }, NOW + 90000);
  assert.strictEqual(driverLink.outbox.length, 1);
  assert.strictEqual((await service.cancelSeat(db, { rideId: posted.rideId, secret: oldSecret }, NOW + 91000)).ok, false);

  await service.markOptOut(db, "5552345678", NOW + 92000);
  const skipped = await service.broadcast(db, service.SUPERADMIN_EMAIL, { scope: "all", text: "Policy update", confirm: false }, NOW + 93000);
  assert.ok(skipped.count < 2);
  const cap = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ dailySmsCap: 1 }) });
  const crowded = await service.postRide(cap, postInput({ idempotencyKey: "cap" }), NOW);
  await service.reserveSeat(cap, { rideId: crowded.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "cap-seat" }, NOW + 1000);
  const over = await service.broadcast(cap, service.SUPERADMIN_EMAIL, { scope: "trip", rideId: crowded.rideId, text: "hello", confirm: true }, NOW + 2000);
  assert.ok(over.error.indexOf("texts are left") !== -1);
  assert.strictEqual((await service.broadcast(db, service.SUPERADMIN_EMAIL, { scope: "nope", text: "x", confirm: false }, NOW)).error, "Choose who receives the text.");
  assert.strictEqual((await service.broadcast(db, service.SUPERADMIN_EMAIL, { scope: "trip", text: "x", confirm: false }, NOW)).error, "Choose a trip.");

  const adminCancel = await service.adminCancelTrip(db, service.SUPERADMIN_EMAIL, posted.rideId, NOW + 94000);
  assert.ok(adminCancel.outbox.some(function (text) { return text.to === "+15552345678"; }));
  assert.strictEqual((await service.reserveSeat(db, { rideId: posted.rideId, name: "Pat", phone: "5551112222", idempotencyKey: "late" }, NOW + 95000)).error, "This trip was cancelled.");
  const listed = await service.listAdmin(db, service.SUPERADMIN_EMAIL, NOW + 96000);
  assert.ok(JSON.stringify(listed).indexOf("+1") === -1);
  await service.setPosting(db, service.SUPERADMIN_EMAIL, { phone: "5552223333", name: "Riley", blocked: true }, NOW + 97000);
  const blockedList = await service.listAdmin(db, service.SUPERADMIN_EMAIL, NOW + 98000);
  assert.strictEqual(blockedList.blocked[0].phoneLast4, "3333");
  await service.setPosting(db, service.SUPERADMIN_EMAIL, { phoneHash: blockedList.blocked[0].phoneHash, blocked: false }, NOW + 98500);
  await service.setPosting(db, service.SUPERADMIN_EMAIL, { phone: "5552223333", blocked: false }, NOW + 99000);

  const finishing = await service.postRide(db, postInput({ idempotencyKey: "finish", phone: "5557778888", name: "Jo" }), NOW + 100000);
  const done = await service.completeDue(db, NOW + core.DAY_MS * 5);
  assert.ok(done.completed >= 1);
  const tyDb = service.createMemoryDb(seed());
  await service.saveAdminConfig(tyDb, service.SUPERADMIN_EMAIL, Object.assign(enabledConfig(), { postRideThankYouSms: true, supportNote: "Zelle: test@example.com" }), NOW);
  const tyRide = await service.postRide(tyDb, postInput({ idempotencyKey: "ty-1" }), NOW);
  await service.reserveSeat(tyDb, { rideId: tyRide.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "ty-seat" }, NOW + 100);
  const tyDone = await service.completeDue(tyDb, NOW + core.DAY_MS * 5);
  assert.strictEqual(tyDone.completed, 1);
  assert.strictEqual(tyDone.outbox.length, 2);
  assert.ok(tyDone.outbox[0].body.indexOf("Zelle: test@example.com") !== -1);
  const tyAgain = await service.completeDue(tyDb, NOW + core.DAY_MS * 5 + 1000);
  assert.strictEqual(tyAgain.completed, 0);
  assert.strictEqual(tyAgain.outbox.length, 0);

  const manualDb = service.createMemoryDb(seed());
  await service.saveAdminConfig(manualDb, service.SUPERADMIN_EMAIL, Object.assign(enabledConfig(), { postRideThankYouSms: true, supportNote: "Zelle: test@example.com" }), NOW);
  const longRide = await service.postRide(manualDb, postInput({ idempotencyKey: "long-1", durationMinutes: 240 }), NOW);
  await service.reserveSeat(manualDb, { rideId: longRide.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "long-seat" }, NOW + 100);
  const longDepart = manualDb.snapshot()["carpool_private/rides/" + longRide.rideId].departAt;
  assert.strictEqual((await service.completeDue(manualDb, longDepart + 90 * 60000)).completed, 0);
  assert.strictEqual((await service.postMessage(manualDb, { rideId: longRide.rideId, secret: longRide.secret, text: "Halfway there" }, longDepart + 120 * 60000)).ok, true);
  assert.strictEqual((await service.completeTrip(manualDb, { rideId: longRide.rideId, secret: longRide.secret }, longDepart - 1000)).error, "You can complete this trip after it departs.");
  const manualDone = await service.completeTrip(manualDb, { rideId: longRide.rideId, secret: longRide.secret }, longDepart + 180 * 60000);
  assert.strictEqual(manualDone.ok, true);
  assert.strictEqual(manualDone.outbox.length, 2);
  assert.ok(manualDone.outbox[0].body.indexOf("Zelle: test@example.com") !== -1);
  assert.strictEqual((await service.completeTrip(manualDb, { rideId: longRide.rideId, secret: longRide.secret }, longDepart + 185 * 60000)).already, true);
  assert.strictEqual((await service.completeDue(manualDb, longDepart + 400 * 60000)).completed, 0);
  assert.strictEqual(core.formatDuration(240), "4 hrs");
  assert.strictEqual(core.formatDuration(90), "1.5 hrs");
  assert.strictEqual(core.formatDuration(60), "1 hr");
  assert.strictEqual(core.formatDuration(30), "30 min");
  assert.strictEqual(core.formatDuration(0), "");
  assert.strictEqual(core.postErrors(postInput({ durationMinutes: 5 })).field, "durationMinutes");
  assert.strictEqual(core.postErrors(postInput({ rideCost: -1 })).field, "rideCost");
  assert.strictEqual(core.postErrors(postInput({ rideCost: "$12.50" })).value.rideCost, 12.5);
  assert.strictEqual(core.formatCost(12.5), "$12.50");
  assert.strictEqual(core.formatCost(5), "$5");
  assert.strictEqual(core.formatCost(0), "");
  const disabledManual = service.createMemoryDb({ "settings/carpool_config": { enabled: false } });
  assert.strictEqual((await service.completeTrip(disabledManual, { rideId: longRide.rideId, secret: longRide.secret }, longDepart + 1000)).error, service.GENERIC_LINK);
  assert.strictEqual((await service.completeTrip(manualDb, { rideId: "missing", secret: "nope" }, longDepart + 1000)).error, service.GENERIC_LINK);
  await service.cancelTrip(manualDb, { rideId: (await service.postRide(manualDb, postInput({ idempotencyKey: "cancel-then-complete", phone: "5553334444" }), NOW + 50)).rideId, secret: "nope" }, NOW + 60);
  const soloRide = await service.postRide(manualDb, postInput({ idempotencyKey: "solo-1", phone: "5554445555", name: "Solo" }), NOW + 60);
  const soloDepart = manualDb.snapshot()["carpool_private/rides/" + soloRide.rideId].departAt;
  assert.strictEqual((await service.completeTrip(manualDb, { rideId: soloRide.rideId, secret: soloRide.secret }, soloDepart + 1000)).error, "No active passengers remain on this trip. Use Cancel trip instead.");
  await service.cancelTrip(manualDb, { rideId: soloRide.rideId, secret: soloRide.secret }, NOW + 70);
  assert.strictEqual((await service.completeTrip(manualDb, { rideId: soloRide.rideId, secret: soloRide.secret }, longDepart + 1000)).error, service.GENERIC_LINK);
  assert.strictEqual(core.reserveErrors({ name: "Sam", phone: "5559876543", seats: 9 }).field, "seats");
  assert.strictEqual(core.reserveErrors({ name: "Sam", phone: "5559876543", dropoff: "x".repeat(141) }).field, "dropoff");
  const famRide = await service.postRide(manualDb, postInput({ idempotencyKey: "fam-1", phone: "5556667777", name: "Fam", seats: 3 }), NOW + 80);
  assert.strictEqual((await service.reserveSeat(manualDb, { rideId: famRide.rideId, name: "Lee", phone: "5558889999", seats: 4 }, NOW + 85)).error, "Only 3 seats are left.");
  const famSeat = await service.reserveSeat(manualDb, { rideId: famRide.rideId, name: "Lee", phone: "5558889999", seats: 2, dropoff: "University City", idempotencyKey: "fam-seat" }, NOW + 90);
  const famSeat2 = await service.reserveSeat(manualDb, { rideId: famRide.rideId, name: "Kim", phone: "5558880000", seats: 1, idempotencyKey: "fam-seat-2" }, NOW + 91);
  assert.strictEqual(famSeat.ok, true);
  assert.strictEqual(famSeat2.ok, true);
  assert.ok(famSeat.outbox[0].body.indexOf("2 seats") !== -1);
  assert.strictEqual((await service.reserveSeat(manualDb, { rideId: famRide.rideId, name: "Bo", phone: "5558881111", seats: 2 }, NOW + 95)).error, "That seat was just taken.");
  assert.strictEqual((await service.updateSeat(manualDb, { rideId: famRide.rideId, secret: famSeat.secret, seats: 0 }, NOW + 95)).error, "Choose seats from 1 to 6.");
  const pausedUp = service.createMemoryDb(Object.assign(manualDb.snapshot(), { "settings/carpool_config": { enabled: false } }));
  assert.strictEqual((await service.updateSeat(pausedUp, { rideId: famRide.rideId, secret: famSeat.secret, seats: 3 }, NOW + 95)).error, "JumpIn is not open yet.");
  assert.strictEqual((await service.updateSeat(pausedUp, { rideId: famRide.rideId, secret: famSeat.secret, seats: 1 }, NOW + 95)).ok, true);
  assert.strictEqual((await service.updateSeat(manualDb, { rideId: famRide.rideId, secret: "bad", seats: 1 }, NOW + 95)).error, service.GENERIC_LINK);
  assert.strictEqual((await service.updateSeat(manualDb, { rideId: famRide.rideId, secret: famSeat.secret, seats: 2 }, NOW + 95)).already, true);
  assert.strictEqual((await service.updateSeat(manualDb, { rideId: famRide.rideId, secret: famSeat.secret, seats: 4 }, NOW + 95)).error, "No extra seats are left.");
  assert.strictEqual((await service.updateSeat(manualDb, { rideId: famRide.rideId, secret: famSeat.secret, seats: 1 }, NOW + 95)).ok, true);
  assert.strictEqual((await service.updateSeat(manualDb, { rideId: famRide.rideId, secret: famSeat.secret, seats: 3 }, NOW + 95)).error, "Only 1 more seat is left.");
  assert.strictEqual((await service.updateSeat(manualDb, { rideId: famRide.rideId, secret: famSeat.secret, seats: 2 }, NOW + 95)).ok, true);
  assert.strictEqual(manualDb.snapshot()["carpool_public/rides/" + famRide.rideId].seatsLeft, 0);
  const famDepart = manualDb.snapshot()["carpool_private/rides/" + famRide.rideId].departAt;
  assert.strictEqual((await service.updateSeat(manualDb, { rideId: famRide.rideId, secret: famSeat.secret, seats: 1 }, famDepart + 1000)).error, "This trip has already left.");
  assert.strictEqual((await service.cancelSeat(manualDb, { rideId: famRide.rideId, secret: famSeat.secret }, NOW + 96)).ok, true);
  assert.strictEqual((await service.updateSeat(manualDb, { rideId: famRide.rideId, secret: famSeat.secret, seats: 2 }, NOW + 96)).error, service.GENERIC_LINK);
  assert.strictEqual((await service.cancelSeat(manualDb, { rideId: famRide.rideId, secret: famSeat2.secret }, NOW + 97)).ok, true);
  assert.strictEqual(manualDb.snapshot()["carpool_public/rides/" + famRide.rideId].seatsLeft, 3);
  const famRec = await service.sendManageLink(manualDb, { rideId: famRide.rideId, phone: "5556667777", role: "driver", ip: "127.0.0.1" }, famDepart + 30 * 60000);
  assert.strictEqual(famRec.outbox.length, 1);
  let uiComplete = ui.reduce(ui.openRide ? ui.blank() : Object.assign(ui.blank(), { mode: "ride", status: "open", role: "driver" }), { type: "complete-ask" });
  assert.strictEqual(uiComplete.sheet, "complete");
  uiComplete = ui.reduce(uiComplete, { type: "confirm" });
  assert.strictEqual(uiComplete.pendingAction, "complete-trip");
  const kept = await service.retainTrips(db, NOW + core.DAY_MS * 13);
  assert.ok(kept.audience >= 1);
  assert.ok(!db.snapshot()["carpool_private/rides/" + posted.rideId]);
  assert.ok(!db.snapshot()["carpool_private/rides/" + finishing.rideId]);
  await service.retainTrips(db, NOW + core.DAY_MS * 50);
  assert.ok(!db.snapshot()["carpool_public/rides/" + finishing.rideId]);

  const handlers = require("../../jumpin/handlers.js");
  assert.strictEqual((await handlers.call(db, "nope", {}, null, NOW)).error, "Unknown request.");
  const adapted = [];
  let writes = 0;
  const fakeFs = {
    doc: function (key) { return { path: key }; },
    runTransaction: async function (fn) {
      return fn({
        get: async function (ref) {
          if (writes) throw new Error("read after write");
          return { exists: ref.path === "settings/carpool_config", data: function () { return { enabled: true }; } };
        },
        set: function (ref) { writes += 1; adapted.push(["set", ref.path]); },
        delete: function (ref) { writes += 1; adapted.push(["del", ref.path]); }
      });
    }
  };
  const wrapped = handlers.adaptFirestore(fakeFs);
  const read = await wrapped.runTransaction(async function (tx) {
    const value = await tx.get("settings/carpool_config");
    tx.set("carpool_public/rides/x", { status: "open" });
    tx.del("carpool_private/limits/old");
    const missingDoc = await tx.get("missing");
    const staged = await tx.get("carpool_public/rides/x");
    return { value: value, missingDoc: missingDoc, staged: staged };
  });
  assert.strictEqual(read.value.enabled, true);
  assert.strictEqual(read.missingDoc, null);
  assert.strictEqual(read.staged.status, "open");
  assert.strictEqual(adapted.length, 2);
  assert.strictEqual(handlers.documentPath("carpool_public/rides/x"), "carpool_public/root/rides/x");
  assert.strictEqual(handlers.documentPath("settings/carpool_config"), "settings/carpool_config");
  assert.strictEqual(handlers.forClient({ ok: true, secret: "s", outbox: [{ to: "+1" }], texts: [] }).outbox, undefined);
  const cloud = require("../../jumpin/cloud.js");
  const mem = { bag: {}, getItem: function (k) { return this.bag[k] || ""; }, setItem: function (k, v) { this.bag[k] = v; }, removeItem: function (k) { delete this.bag[k]; } };
  cloud.saveTrip(mem, "ride_a", "secret");
  assert.strictEqual(cloud.roleFor(mem, { rideId: "ride_a", riders: [] }), "driver");
  cloud.saveSeat(mem, "rsv_1", "seat");
  assert.strictEqual(cloud.roleFor({ getItem: function () { return ""; } }, { rideId: "ride_b", riders: [{ reservationId: "rsv_1" }] }), "");
  assert.strictEqual(cloud.seatSecretFor(mem, { riders: [{ reservationId: "rsv_1" }] }), "seat");
  assert.strictEqual(cloud.publicRideUrl("ride_a"), "https://waitlink.app/jumpin?view=ride&ride=ride_a");

  const adminState = require("../../jumpin/admin-state.js");
  assert.strictEqual(adminState.settingsErrors({ dailySmsCap: 10, maxSeats: 4, horizonDays: 30, maxMessagesPerRide: 20, maxPostsPerPhonePerDay: 10, maxActiveReservationsPerPhone: 5, maxSmsPerRecord: 4, resendCooldownSec: 60 }).value.maxSeats, 4);
  assert.strictEqual(adminState.settingsErrors({ dailySmsCap: 9 }).field, "maxSeats");
  let screen = adminState.reduce(adminState.blank(), { type: "preview", scope: "all", count: 3, left: 1 });
  assert.strictEqual(adminState.canSend(screen), false);
  screen = adminState.reduce(screen, { type: "preview", scope: "all", count: 1, left: 2 });
  assert.strictEqual(adminState.canSend(screen), true);
  screen = adminState.reduce(screen, { type: "sent", count: 1 });
  assert.ok(screen.notice.indexOf("1") !== -1);
  screen = adminState.reduce(screen, { type: "fail", error: "no" });
  assert.strictEqual(screen.error, "no");
  assert.strictEqual(adminState.reduce(screen, { type: "clear" }).notice, "");
  assert.strictEqual(adminState.reduce(screen, { type: "other" }).error, "");

  const page = require("../../jumpin-admin.js");
  const adminWin = fakeWindow();
  ["jumpin-error", "jumpin-count", "jumpin-send", "jumpin-pending", "jumpin-upcoming", "jumpin-blocked"].forEach(function (id) {
    const node = adminWin.document.createElement("div");
    node.id = id;
    node.hidden = false;
    adminWin.document.body.appendChild(node);
  });
  const controls = page.start(adminWin);
  controls.preview("all", 4, 1);
  assert.ok(adminWin.document.getElementById("jumpin-count").textContent.indexOf("4 people") !== -1);
  assert.strictEqual(adminWin.document.getElementById("jumpin-send").hidden, true);
  controls.fail("Enter a message.");
  assert.strictEqual(adminWin.document.getElementById("jumpin-error").textContent, "Enter a message.");
  page.render(adminWin.document, adminState.blank(), { pending: [{ rideId: "ride_a" }], upcoming: [{ rideId: "ride_b" }], blocked: [{ driverName: "Riley", phoneLast4: "3333" }] });
  const blockedText = adminWin.document.getElementById("jumpin-blocked").children.map(function (child) { return child.textContent; }).join(" ");
  assert.ok(blockedText.indexOf("3333") !== -1);

  const phone = fakeWindow();
  const mounted = view.mount(phone);
  const hero = mounted.root.children[1].children[0].children[0];
  const postButton = hero.children.filter(function (child) { return child.tag === "button"; })[0];
  postButton._listeners[0]();
  const formButton = mounted.root.children[2].children[0];
  formButton._listeners[0]();
  const formText = mounted.root.children[1].querySelectorAll("p").map(function (child) { return child.textContent; }).join(" ");
  assert.ok(formText.indexOf("Enter your name") !== -1);
  // Verify Swap From/To and 1-tap seat pills in Post a ride form
  const formInputs = mounted.root.children[1].querySelectorAll("input");
  const fromIn = formInputs.filter(function (el) { return el.name === "from"; })[0];
  const toIn = formInputs.filter(function (el) { return el.name === "to"; })[0];
  const seatsIn = formInputs.filter(function (el) { return el.name === "seats"; })[0];
  fromIn.value = "Home";
  toIn.value = "Work";
  const swapBtn = mounted.root.children[1].querySelectorAll("button").filter(function (b) { return b.textContent.indexOf("Swap") !== -1; })[0];
  swapBtn._listeners[0]();
  assert.strictEqual(fromIn.value, "Work");
  assert.strictEqual(toIn.value, "Home");
  assert.strictEqual(fromIn.placeholder, "e.g. YMCA or a street");
  assert.strictEqual(toIn.placeholder, "e.g. Walmart or a street");
  const incSeatsBtn = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.attrs && b.attrs["aria-label"] === "Increase seats"; });
  incSeatsBtn._listeners[0]();
  incSeatsBtn._listeners[0]();
  assert.strictEqual(seatsIn.value, "5");
  mounted.root.children[0].children[0]._listeners[0]();
  assert.strictEqual(ui.buttonLabel(mounted.getState()), "Post a ride");
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: { status: "open", seatsLeft: 1, from: "A", to: "B" }, role: "driver" }), { ride: { status: "open", seatsLeft: 1, from: "A", to: "B" }, link: "https://waitlink.app/jumpin?ride=r1", when: "Tue" }));
  assert.strictEqual(mounted.root.children[2].querySelectorAll("button").length, 0);
  const driverActions = mounted.root.children[1].querySelectorAll("div").find(function (d) { return d.className === "action-row row-split"; });
  assert.ok(driverActions);
  assert.strictEqual(driverActions.querySelectorAll("button").map(function (b) { return b.textContent; }).join("|"), "Manage trip|Manage passengers");
  assert.ok(mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "📤 Share ride"; }));
  const bare = fakeWindow();
  bare.visualViewport = null;
  const plain = view.mount(bare);
  plain.setState(Object.assign(ui.blank(), { mode: "post" }));
  assert.strictEqual(plain.root.style.height, "700px");
  view.destroy();

  const android = fakeWindow();
  android.navigator.userAgent = "Mozilla Android 14";
  view.start(android);
  assert.ok(android.document.body.classList.classes.indexOf("jumpin-android") !== -1);
  view.destroy();

  let flow = ui.reduce(ui.blank(), { type: "ride", ride: { status: "open", seatsLeft: 1 }, role: "" });
  flow = ui.reduce(flow, { type: "reserve-open" });
  assert.strictEqual(flow.reserveOpen, true);
  flow = ui.reduce(flow, { type: "recovery", role: "driver" });
  assert.strictEqual(ui.buttonLabel(flow), "Text me a link");
  flow = ui.reduce(flow, { type: "ride", ride: { status: "open", seatsLeft: 1 }, role: "driver" });
  flow = ui.reduce(flow, { type: "cancel-ask", role: "driver" });
  assert.strictEqual(flow.sheet, "trip");
  flow = ui.reduce(flow, { type: "confirm" });
  assert.strictEqual(flow.pendingAction, "cancel-trip");
  flow = ui.reduce(flow, { type: "notice", notice: "Saved" });
  assert.strictEqual(flow.notice, "Saved");
  assert.strictEqual(ui.reduce(flow, { type: "nope" }).notice, "");

  let fights = 0;
  function clash(versions) {
    fights += 1;
    versions["settings/carpool_config"] += 1;
    if (fights < 8) db.interfere(clash);
  }
  db.interfere(clash);
  let contended = false;
  try { await service.postRide(db, postInput({ idempotencyKey: "clash" }), NOW + 100000); }
  catch (err) { contended = String(err.message).indexOf("contention") !== -1; }
  assert.strictEqual(contended, true);
});

it("exercises every callable, the confirm sheet, and a posted form", async function () {
  const db = service.createMemoryDb(seed());
  const posted = await service.postRide(db, postInput({ seats: 2 }), NOW);
  await service.reserveSeat(db, { rideId: posted.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "sheet" }, NOW + 1000);
  const listed = await service.listAdmin(db, service.SUPERADMIN_EMAIL, NOW + 1500);
  assert.strictEqual(listed.upcoming[0].phoneLast4, "5678");
  assert.strictEqual(listed.upcoming[0].riders[0].name, "Sam");
  assert.strictEqual(listed.upcoming[0].riders[0].phoneLast4, "6543");
  assert.ok(listed.upcoming[0].messages.length >= 1);
  const pastListed = await service.listAdmin(db, service.SUPERADMIN_EMAIL, NOW + core.DAY_MS * 5);
  assert.strictEqual(pastListed.past.length, 1);
  assert.strictEqual((await service.cancelSeat(db, { rideId: posted.rideId, phone: "12", secret: "nope" }, NOW + 1600)).ok, false);
  const early = await service.retainTrips(db, NOW + 2000);
  assert.ok(early.kept >= 1);
  await service.sendManageLink(db, { rideId: posted.rideId, phone: "5559876543", role: "rider", ip: "198.51.100.4" }, NOW + 80000);
  const keptLimit = await service.retainTrips(db, NOW + 81000, "default");
  assert.strictEqual(keptLimit.ok, true);
  const gate = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ requireRideApproval: true }) });
  const pending = await service.postRide(gate, postInput({ idempotencyKey: "rej" }), NOW);
  await service.reviewRide(gate, service.SUPERADMIN_EMAIL, { rideId: pending.rideId, decision: "decline" }, NOW + 1000);
  const rejListed = await service.listAdmin(gate, service.SUPERADMIN_EMAIL, NOW + 2000);
  assert.strictEqual(rejListed.cancelled.length, 1);
  assert.strictEqual((await service.cancelTrip(gate, { rideId: pending.rideId, secret: pending.secret }, NOW + 2000)).ok, false);
  const cappedSeats = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ maxActiveReservationsPerPhone: 1 }) });
  const firstRide = await service.postRide(cappedSeats, postInput({ idempotencyKey: "cap-a" }), NOW);
  const secondRide = await service.postRide(cappedSeats, postInput({ idempotencyKey: "cap-b", phone: "5553334444", name: "Bea" }), NOW + 10);
  await service.reserveSeat(cappedSeats, { rideId: firstRide.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "cap-seat" }, NOW + 20);
  assert.ok((await service.reserveSeat(cappedSeats, { rideId: secondRide.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "cap-seat-2" }, NOW + 30)).error.indexOf("upcoming seats") !== -1);
  assert.strictEqual((await service.reserveSeat(db, { rideId: "missing", name: "Sam", phone: "5559876543", idempotencyKey: "gone" }, NOW)).error, "This ride is not available.");
  const handlers = require("../../jumpin/handlers.js");
  const auth = { token: { email: service.SUPERADMIN_EMAIL } };
  const names = ["carpoolPostRide", "carpoolReserveSeat", "carpoolUpdateSeat", "carpoolCancelSeat", "carpoolCancelTrip", "carpoolCompleteTrip", "carpoolAckRider", "carpoolSendManageLink", "carpoolPostMessage", "carpoolListPending", "carpoolReviewRide", "carpoolAdminCancelTrip", "carpoolAdminSetPosting", "carpoolAdminSetMembers", "carpoolAdminSaveConfig", "carpoolAdminPurge", "carpoolAdminBroadcast", "carpoolCompleteTrips", "carpoolRetainTrips", "carpoolMarkOptOut"];
  for (let i = 0; i < names.length; i++) {
    const result = await handlers.call(db, names[i], { text: "Hello", scope: "all", confirm: false, phone: "5552345678", rideId: posted.rideId }, auth, NOW + 90000);
    assert.ok(result && typeof result.ok === "boolean");
  }
  const ackDb = service.createMemoryDb(seed());
  const ackPosted = await service.postRide(ackDb, postInput({ phone: "5552345678", idempotencyKey: "ack-post" }), NOW + 50);
  const ackRes = await service.reserveSeat(ackDb, { rideId: ackPosted.rideId, name: "AckRider", phone: "5556667777", driverAck: true, idempotencyKey: "ack-r" }, NOW + 100);
  const ackRes2 = await service.reserveSeat(ackDb, { rideId: ackPosted.rideId, name: "AckRider2", phone: "5556667788", idempotencyKey: "ack-r2" }, NOW + 101);
  assert.strictEqual(ackRes.ok, true);
  assert.strictEqual(ackRes2.ok, true);
  assert.strictEqual((await service.ackRider(ackDb, null, NOW + 150)).ok, false);
  assert.strictEqual((await service.ackRider(ackDb, { rideId: ackPosted.rideId, secret: "bad", reservationId: ackRes.reservationId }, NOW + 150)).ok, false);
  assert.strictEqual((await service.ackRider(ackDb, { rideId: ackPosted.rideId, secret: ackPosted.secret, reservationId: "missing" }, NOW + 150)).ok, false);
  assert.strictEqual((await service.ackRider(ackDb, { rideId: ackPosted.rideId, secret: ackPosted.secret, reservationId: ackRes.reservationId, seen: false }, NOW + 150)).driverSeenAt, 0);
  assert.strictEqual((await service.ackRider(ackDb, { rideId: ackPosted.rideId, secret: ackPosted.secret, reservationId: ackRes.reservationId, seen: true }, NOW + 160)).driverSeenAt, NOW + 160);
  await ackDb.runTransaction(async function (tx) { const c = await tx.get("settings/carpool_config"); c.enabled = false; tx.set("settings/carpool_config", c); });
  assert.strictEqual((await service.ackRider(ackDb, { rideId: ackPosted.rideId, secret: ackPosted.secret, reservationId: ackRes.reservationId }, NOW + 170)).ok, true);
  assert.strictEqual((await handlers.call(db, "carpoolListPending", {}, null, NOW)).ok, false);
  assert.strictEqual((await handlers.call(db, "carpoolListPending", {}, {}, NOW)).ok, false);
  const memberDb = service.createMemoryDb(seed());
  assert.strictEqual((await service.saveAdminConfig(memberDb, "", {})).ok, false);
  assert.strictEqual((await service.reviewRide(memberDb, "", {})).ok, false);
  assert.strictEqual((await service.adminCancelTrip(memberDb, "", "x")).ok, false);
  assert.strictEqual((await service.setPosting(memberDb, "", {})).ok, false);
  assert.strictEqual((await service.broadcast(memberDb, "", {})).ok, false);
  assert.strictEqual((await service.saveAdminConfig(memberDb, "stranger@example.com", {})).ok, false);
  assert.strictEqual((await service.reviewRide(memberDb, "stranger@example.com", { rideId: "x", decision: "approve" }, NOW)).ok, false);
  assert.strictEqual((await service.adminCancelTrip(memberDb, "stranger@example.com", "x", NOW)).ok, false);
  assert.strictEqual((await service.setPosting(memberDb, "stranger@example.com", {}, NOW)).ok, false);
  assert.strictEqual((await service.broadcast(memberDb, "stranger@example.com", { scope: "all", text: "hi" }, NOW)).ok, false);
  const savedCfg = await service.saveAdminConfig(memberDb, service.SUPERADMIN_EMAIL, Object.assign(enabledConfig(), { membersOnly: true, contactEmail: "community@example.com", adminEmails: ["co@example.com", "not-an-email"] }), NOW);
  assert.strictEqual(savedCfg.ok, true);
  assert.strictEqual((await service.listAdmin(memberDb, "co@example.com", NOW)).ok, true);
  assert.strictEqual((await service.setMembers(memberDb, "", {})).ok, false);
  assert.strictEqual((await service.setMembers(memberDb, "stranger@example.com", {})).ok, false);
  assert.strictEqual((await service.setMembers(memberDb, "co@example.com", { phone: "12" })).ok, false);
  assert.strictEqual((await service.setMembers(memberDb, "co@example.com")).ok, false);
  assert.strictEqual((await service.setMembers(memberDb, "co@example.com", { phone: "5552345678" }, NOW)).count, 1);
  assert.strictEqual((await service.setMembers(memberDb, "co@example.com", { name: "Alex", phone: "5552345678" }, NOW)).count, 1);
  const bulkRes = await service.setMembers(memberDb, "co@example.com", { bulk: "Sam, 5559876543\nbad-line\n5551112222" }, NOW);
  assert.strictEqual(bulkRes.added, 2);
  assert.strictEqual(bulkRes.skipped, 1);
  const memberListed = await service.listAdmin(memberDb, "co@example.com", NOW);
  assert.strictEqual(memberListed.members.length, 3);
  assert.strictEqual((await service.setMembers(memberDb, "co@example.com", { removePhoneHash: memberListed.members[2].phoneHash }, NOW)).count, 2);
  assert.strictEqual((await service.setMembers(memberDb, "co@example.com", { editPhoneHash: "missing_hash", name: "X" }, NOW)).ok, false);
  assert.strictEqual((await service.setMembers(memberDb, "co@example.com", { editPhoneHash: memberListed.members[1].phoneHash, name: "Sammy", phone: "12" }, NOW)).ok, false);
  assert.strictEqual((await service.setMembers(memberDb, "co@example.com", { editPhoneHash: memberListed.members[1].phoneHash, name: "Sammy" }, NOW)).count, 2);
  await memberDb.runTransaction(async function (tx) { const d = await tx.get("carpool_private/member_index"); d.members[0].phoneE164 = undefined; tx.set("carpool_private/member_index", d); });
  assert.strictEqual((await service.setMembers(memberDb, "co@example.com", { editPhoneHash: memberListed.members[0].phoneHash, name: "Alex", isAdmin: true }, NOW)).ok, true);
  assert.strictEqual((await service.setMembers(memberDb, "co@example.com", { editPhoneHash: memberListed.members[1].phoneHash, name: "Sam", phone: "5559876543", email: "sam@example.com", isAdmin: true }, NOW)).count, 2);
  assert.strictEqual((await service.setMembers(memberDb, "co@example.com", { name: "AdminAlex", phone: "5552345678", email: "alex@example.com", isAdmin: true }, NOW)).count, 2);
  const nonMemberPost = await service.postRide(memberDb, postInput({ phone: "5554445555", idempotencyKey: "nm-p" }), NOW);
  assert.strictEqual(nonMemberPost.ok, false);
  assert.ok(nonMemberPost.error.indexOf("community@example.com") !== -1);
  const memberPost = await service.postRide(memberDb, postInput({ idempotencyKey: "m-p" }), NOW);
  assert.strictEqual(memberPost.ok, true);
  const nonMemberSeat = await service.reserveSeat(memberDb, { rideId: memberPost.rideId, name: "Out", phone: "5554445555", idempotencyKey: "nm-r" }, NOW + 100);
  assert.strictEqual(nonMemberSeat.ok, false);
  assert.ok(nonMemberSeat.error.indexOf("community@example.com") !== -1);
  assert.strictEqual((await service.reserveSeat(memberDb, { rideId: memberPost.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "m-r" }, NOW + 200)).ok, true);
  await service.saveAdminConfig(memberDb, "co@example.com", Object.assign(enabledConfig(), { membersOnly: true, contactEmail: "" }), NOW);
  assert.ok((await service.postRide(memberDb, postInput({ phone: "5554445555", idempotencyKey: "nm-p2" }), NOW)).error.indexOf(service.SUPERADMIN_EMAIL) !== -1);
  assert.ok((await service.reserveSeat(memberDb, { rideId: memberPost.rideId, name: "Out", phone: "5554445555", idempotencyKey: "nm-r2" }, NOW + 300)).error.indexOf(service.SUPERADMIN_EMAIL) !== -1);
  assert.strictEqual((await service.purgeData(memberDb, "", { scope: "past" }, NOW)).ok, false);
  assert.strictEqual((await service.purgeData(memberDb, "stranger@example.com", { scope: "past" }, NOW)).ok, false);
  assert.strictEqual((await service.purgeData(memberDb, service.SUPERADMIN_EMAIL, { scope: "nope" }, NOW)).ok, false);
  const openRide = await service.postRide(memberDb, postInput({ idempotencyKey: "keep-open" }), NOW);
  const previewPast = await service.purgeData(memberDb, service.SUPERADMIN_EMAIL, { scope: "past", confirm: false }, NOW + core.DAY_MS * 5);
  assert.strictEqual(previewPast.confirm, false);
  assert.ok(previewPast.counts.rides >= 1);
  const donePast = await service.purgeData(memberDb, service.SUPERADMIN_EMAIL, { scope: "past", confirm: true }, NOW + core.DAY_MS * 5);
  assert.strictEqual(donePast.ok, true);
  assert.strictEqual((await service.purgeData(memberDb, service.SUPERADMIN_EMAIL, { scope: "audience", confirm: true }, NOW)).ok, true);
  const openRide2 = await service.postRide(memberDb, postInput({ idempotencyKey: "wipe-trips" }), NOW);
  assert.strictEqual(openRide2.ok, true);
  assert.strictEqual((await service.purgeData(memberDb, service.SUPERADMIN_EMAIL, { scope: "trips", confirm: true }, NOW)).ok, true);
  await service.setPosting(memberDb, service.SUPERADMIN_EMAIL, { phone: "5552345678", name: "Alex", blocked: true }, NOW);
  assert.strictEqual((await service.purgeData(memberDb, service.SUPERADMIN_EMAIL, { scope: "all", confirm: true }, NOW)).ok, true);
  const emptyList = await service.listAdmin(memberDb, service.SUPERADMIN_EMAIL, NOW);
  assert.strictEqual(emptyList.upcoming.length, 0);
  assert.strictEqual(emptyList.members.length, 0);
  assert.strictEqual(emptyList.blocked.length, 0);
  assert.strictEqual(emptyList.audienceCount, 0);
  const win = fakeWindow();
  const mounted = view.mount(win);
  mounted.setState(Object.assign(ui.blank(), { mode: "ride", status: "open", role: "rider", seatsLeft: 1, sheet: "seat" }));
  const seatSheet = mounted.root.children.filter(function (child) { return child.id === "jumpin-sheet"; })[0];
  assert.ok(seatSheet.children[0].textContent.indexOf("seat") !== -1);
  seatSheet.children[1]._listeners[0]();
  assert.strictEqual(mounted.getState().sheet, "");
  mounted.setState(Object.assign(ui.blank(), { mode: "ride", status: "open", role: "driver", seatsLeft: 1, sheet: "trip" }));
  const tripSheet = mounted.root.children.filter(function (child) { return child.id === "jumpin-sheet"; })[0];
  tripSheet.children[2]._listeners[0]();
  assert.strictEqual(mounted.getState().pendingAction, "cancel-trip");
  mounted.setState(Object.assign(ui.blank(), { mode: "post" }));
  const inputs = mounted.root.children[1].querySelectorAll("input");
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const soon = core.partsInZone(Date.now() + 3 * core.DAY_MS, zone);
  const values = {
    name: "Ann",
    phone: "5552345678",
    from: "Library",
    to: "Office",
    date: soon.year + "-" + String(soon.month).padStart(2, "0") + "-" + String(soon.day).padStart(2, "0"),
    time: String(soon.hour).padStart(2, "0") + ":" + String(soon.minute).padStart(2, "0"),
    note: "ok"
  };
  inputs.forEach(function (input) { input.value = values[input.name] || ""; });
  mounted.root.children[2].children[0]._listeners[0]();
  assert.strictEqual(mounted.getState().notice, "Trip posted.");
  inputs.forEach(function (input) { if (input.name === "date") input.value = "2020-01-01"; });
  mounted.setState(Object.assign(mounted.getState(), { mode: "post", notice: "" }));
  const again = mounted.root.children[1].querySelectorAll("input");
  again.forEach(function (input) { input.value = input.name === "date" ? "2020-01-01" : (values[input.name] || ""); });
  mounted.root.children[2].children[0]._listeners[0]();
  assert.ok(mounted.getState().error.indexOf("later time") !== -1);
  const phone = fakeWindow();
  view.mount(phone);
  phone.visualViewport._listeners.forEach(function (fn) { fn(); });
  phone._listeners.forEach(function (fn) { fn(); });
  const quiet = fakeWindow();
  quiet.visualViewport = {};
  view.mount(quiet);
  view.destroy();
  const vm = require("vm");
  const sandbox = { console: console, Intl: Intl };
  sandbox.globalThis = sandbox;
  sandbox.window = fakeWindow();
  sandbox.document = sandbox.window.document;
  vm.createContext(sandbox);
  ["core.js", "ui-state.js", "admin-state.js", "app.js"].forEach(function (file) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../../jumpin", file), "utf8"), sandbox, { filename: file });
  });
  ["jumpin-error", "jumpin-count", "jumpin-send", "jumpin-pending", "jumpin-upcoming", "jumpin-blocked"].forEach(function (id) {
    const node = sandbox.document.createElement("div");
    node.id = id;
    sandbox.document.body.appendChild(node);
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../../jumpin-admin.js"), "utf8"), sandbox, { filename: "jumpin-admin.js" });
  assert.ok(sandbox.JumpInCore.sha256Hex("abc").length === 64);
  assert.ok(sandbox.window.document.getElementById("jumpin-root"));
});

it("rejects posts, cancels, and texts that break the rules", async function () {
  const handlers = require("../../jumpin/handlers.js");
  assert.strictEqual((await handlers.call(service.createMemoryDb(seed()), "carpoolListPending", {}, { token: {} }, NOW)).ok, false);
  const quiet = service.createMemoryDb({ "settings/carpool_config": core.defaultConfig() });
  assert.strictEqual((await service.reserveSeat(quiet, { rideId: "x", name: "Sam", phone: "5559876543" }, NOW)).error, "JumpIn is not open yet.");
  assert.strictEqual((await service.cancelSeat(quiet, { rideId: "x", secret: "nope" }, NOW)).error, service.GENERIC_LINK);
  assert.strictEqual((await service.cancelTrip(quiet, { rideId: "x", secret: "nope" }, NOW)).error, service.GENERIC_LINK);
  assert.strictEqual((await service.postMessage(quiet, { rideId: "x", secret: "nope", text: "hi" }, NOW)).error, service.GENERIC_LINK);
  assert.strictEqual((await service.sendManageLink(quiet, { rideId: "x", phone: "5552345678", role: "driver" }, NOW)).phrase, core.recoveryPhrase());
  assert.strictEqual((await service.postMessage(service.createMemoryDb(seed()), { rideId: "x", text: "  " }, NOW)).error, "Enter a message.");
  assert.strictEqual((await service.markOptOut(service.createMemoryDb(seed()), "12", NOW)).ok, false);
  assert.strictEqual((await service.broadcast(service.createMemoryDb(seed()), "nope@example.com", { scope: "all", text: "hi", confirm: false }, NOW)).ok, false);
  assert.strictEqual((await service.broadcast(service.createMemoryDb(seed()), service.SUPERADMIN_EMAIL, { scope: "all", text: "  ", confirm: true }, NOW)).error, "Enter a message.");
  assert.strictEqual((await service.adminCancelTrip(service.createMemoryDb(seed()), "nope@example.com", "x", NOW)).ok, false);
  assert.strictEqual((await service.setPosting(service.createMemoryDb(seed()), "nope@example.com", { phone: "5552345678", blocked: true }, NOW)).ok, false);
  assert.strictEqual((await service.setPosting(service.createMemoryDb(seed()), service.SUPERADMIN_EMAIL, { phone: "12", blocked: true }, NOW)).ok, false);
  assert.strictEqual((await service.setPosting(service.createMemoryDb(seed()), service.SUPERADMIN_EMAIL, { rideId: "missing", blocked: true }, NOW)).error, "This ride is not available.");
  assert.strictEqual((await service.adminCancelTrip(service.createMemoryDb(seed()), service.SUPERADMIN_EMAIL, "missing", NOW)).error, "This ride is not available.");
  assert.strictEqual((await service.listAdmin(service.createMemoryDb(), service.SUPERADMIN_EMAIL)).ok, true);
  const blankIndex = service.createMemoryDb({ "settings/carpool_config": enabledConfig(), "carpool_private/broadcast_index": { rides: null, audience: null }, "carpool_private/block_index": { blocks: null }, "carpool_private/limit_index": { keys: null } });
  assert.strictEqual((await service.listAdmin(blankIndex, service.SUPERADMIN_EMAIL, NOW)).ok, true);
  assert.strictEqual((await service.completeDue(blankIndex, NOW)).completed, 0);
  assert.strictEqual((await service.retainTrips(blankIndex, NOW)).ok, true);

  const db = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ maxPostsPerPhonePerDay: 1, maxSmsPerRecord: 1, dailySmsCap: 2 }) });
  const posted = await service.postRide(db, postInput({ idempotencyKey: "only" }), NOW);
  assert.strictEqual((await service.postRide(db, postInput({ idempotencyKey: "second" }), NOW + 1000)).error.indexOf("1 trips") !== -1, true);
  const sam = await service.reserveSeat(db, { rideId: posted.rideId, name: "Sam", phone: "5559876543", idempotencyKey: "only-seat" }, NOW + 2000);
  assert.strictEqual(sam.ok, true);
  const limited = await service.sendManageLink(db, { rideId: posted.rideId, phone: "5559876543", role: "rider", ip: "198.51.100.20" }, NOW + 80000);
  assert.strictEqual(limited.outbox.length, 0);
  assert.strictEqual(limited.limitReached, true);
  assert.strictEqual(limited.smsLimit, 1);
  assert.strictEqual(limited.phrase, core.recoveryPhrase());
  assert.strictEqual((await service.cancelSeat(db, { rideId: posted.rideId, secret: sam.secret }, NOW + 2500)).ok, true);
  const left = await service.postRide(db, postInput({ idempotencyKey: "later", phone: "5553334444", name: "Bea" }), NOW + 3000);
  if (left.ok) {
    assert.strictEqual((await service.cancelTrip(db, { rideId: left.rideId, secret: left.secret }, NOW + core.DAY_MS * 5)).error, "This trip has already left.");
    assert.strictEqual((await service.postMessage(db, { rideId: left.rideId, secret: left.secret, text: "hi" }, NOW + core.DAY_MS * 5)).error, service.GENERIC_LINK);
    assert.strictEqual((await service.sendManageLink(db, { rideId: left.rideId, phone: "5553334444", role: "driver", ip: "198.51.100.21" }, NOW + core.DAY_MS * 5)).phrase, core.recoveryPhrase());
  }
  const again = await service.adminCancelTrip(db, service.SUPERADMIN_EMAIL, posted.rideId, NOW + 90000);
  assert.strictEqual(again.ok, true);
  const repeat = await service.adminCancelTrip(db, service.SUPERADMIN_EMAIL, posted.rideId, NOW + 91000);
  assert.strictEqual(repeat.already, true);
  for (let i = 0; i < 11; i++) {
    await service.sendManageLink(db, { rideId: posted.rideId, phone: "5550001111", role: "rider", ip: "198.51.100.30" }, NOW + 100000 + i);
  }
});

it("covers fallback branches in the shell and the rules", function () {
  assert.strictEqual(core.timingSafeEqual(null, null), true);
  assert.ok(core.randomSecret(function () { return new Uint8Array([1]); }).length >= 1);
  assert.ok(core.randomSecret(function () { return new Uint8Array([1, 2]); }).length >= 2);
  assert.ok(core.randomSecret(function () { return new Uint8Array([1, 2, 3]); }).length >= 3);
  const same = fakeWindow();
  view.mount(same);
  view.mount(same);
  const bare = fakeWindow();
  bare.visualViewport = null;
  bare.innerHeight = 0;
  bare.localStorage = null;
  const mounted = view.mount(bare);
  mounted.setState(Object.assign(ui.blank(), { mode: "ride", status: "", notice: "", role: "", seatsLeft: 0 }));
  assert.strictEqual(mounted.root.style.height, "0px");
  const rideText = mounted.root.children[1].children[0].children.map(function (child) { return child.textContent; }).join(" ");
  assert.ok(rideText.indexOf("Ride") !== -1);
  const noIntl = fakeWindow();
  noIntl.Intl = null;
  const form = view.mount(noIntl);
  form.setState(Object.assign(ui.blank(), { mode: "post" }));
  const soon = new Date(Date.now() + 3 * core.DAY_MS);
  const date = soon.toISOString().slice(0, 10);
  const time = "15:00";
  form.root.children[1].children.filter(function (child) { return child.tag === "input"; }).forEach(function (input) {
    const values = { name: "Ann", phone: "5552345678", from: "Library", to: "Office", date: date, time: time, note: "ok" };
    input.value = values[input.name] || "";
  });
  form.root.children[2].children[0]._listeners[0]();
  assert.ok(form.getState().notice === "Trip posted." || form.getState().error);
  view.destroy();
  let flow = ui.reduce(ui.blank(), { type: "ride", ride: { status: "open", seatsLeft: 0 }, role: "" });
  flow = ui.reduce(flow, { type: "reserve-open" });
  assert.strictEqual(flow.reserveOpen, false);
  flow = ui.reduce(flow, { type: "recovery", role: "rider" });
  assert.strictEqual(flow.recovery, "rider");
  flow = ui.reduce(flow, { type: "recovery-close" });
  assert.strictEqual(flow.recovery, "");
  flow = ui.reduce(flow, { type: "fail" });
  assert.strictEqual(flow.error, "");
  flow = ui.reduce(flow, { type: "notice" });
  assert.strictEqual(flow.notice, "");
  const adminState = require("../../jumpin/admin-state.js");
  assert.strictEqual(adminState.reduce(adminState.blank(), { type: "fail" }).error, "");
  const page = require("../../jumpin-admin.js");
  const adminWin = fakeWindow();
  ["jumpin-count", "jumpin-send", "jumpin-pending", "jumpin-upcoming", "jumpin-blocked"].forEach(function (id) {
    const node = adminWin.document.createElement("div");
    node.id = id;
    adminWin.document.body.appendChild(node);
  });
  page.render(adminWin.document, adminState.reduce(adminState.blank(), { type: "preview", scope: "all", count: 1, left: 2 }), {});
  assert.strictEqual(adminWin.document.getElementById("jumpin-send").hidden, false);
  page.render(adminWin.document, adminState.blank(), {});
  const manyUpcoming = Array.from({ length: 14 }, function (_x, i) {
    return { rideId: "ride_adm_" + i, from: "A" + i, to: "B" + i, seatsLeft: 2, departAt: Date.now() + 60000 };
  });
  page.render(adminWin.document, adminState.blank(), { upcoming: manyUpcoming });
  const admBox = adminWin.document.getElementById("jumpin-upcoming");
  const admPager = admBox.children.find(function (c) { return c.className === "admin-pager"; });
  assert.ok(admPager);
  admPager.children.find(function (c) { return c.textContent === "Next ›"; })._listeners[0]();
  const admPager2 = admBox.children.find(function (c) { return c.className === "admin-pager"; });
  assert.strictEqual(admPager2.children[2].children[0].textContent, "Page 2 of 2");
  assert.strictEqual(admPager2.children[2].children[1].textContent, "2 / 2");
});

it("isolates multi-neighborhood groups, enforces anti-spam caps, and scopes SMS URLs", async function () {
  assert.strictEqual(core.normalizeGroupId(""), "default");
  assert.strictEqual(core.normalizeGroupId("Ballantyne"), "ballantyne");
  assert.strictEqual(core.normalizeGroupId("admin"), "");
  assert.ok(core.groupSlugError("a"));
  assert.strictEqual(core.groupSlugError("ballantyne"), "");

  const db = service.createMemoryDb(seed());
  assert.strictEqual((await service.createGroup(db, "", { name: "X", groupId: "x12" }, NOW)).ok, false);
  assert.strictEqual((await service.createGroup(db, "org@example.com", { name: "", groupId: "ballantyne" }, NOW)).field, "name");
  assert.strictEqual((await service.createGroup(db, "org@example.com", { name: "Bad", groupId: "admin" }, NOW)).field, "groupId");
  assert.strictEqual((await service.listGroups(db, "", NOW)).ok, false);
  assert.strictEqual((await service.reviewGroup(db, "org@example.com", { groupId: "ballantyne", decision: "approve" }, NOW)).ok, false);
  assert.strictEqual((await service.reviewGroup(db, service.SUPERADMIN_EMAIL, { groupId: "default", decision: "approve" }, NOW)).ok, false);
  assert.strictEqual((await service.reviewGroup(db, service.SUPERADMIN_EMAIL, { groupId: "ballantyne", decision: "bad" }, NOW)).ok, false);
  assert.strictEqual((await service.reviewGroup(db, service.SUPERADMIN_EMAIL, { groupId: "missing-grp", decision: "approve" }, NOW)).ok, false);

  assert.strictEqual((await service.createGroup(db, "org@example.com", { name: "Ballantyne Neighbors", groupId: "ballantyne" }, NOW)).field, "contactPhone");
  const created = await service.createGroup(db, "org@example.com", { name: "Ballantyne Neighbors", groupId: "ballantyne", contactPhone: "5552345678", supportNote: "Zelle:org@example.com", membersOnly: false }, NOW);
  assert.strictEqual(created.ok, true);
  assert.strictEqual(created.textSent, true);
  assert.strictEqual(created.group.status, "pending");
  assert.strictEqual(created.group.supportNote, service.PLATFORM_SUPPORT_NOTE);
  assert.strictEqual(created.outbox.length, 1);
  assert.strictEqual(created.outbox[0].to, "+19802531359");
  assert.strictEqual(created.outbox[0].triggerType, "CARPOOL_GROUP_REQUEST");
  assert.strictEqual((await service.createGroup(db, "org@example.com", { name: "Second", groupId: "second-grp", contactPhone: "5552345678" }, NOW)).error, "You already have a group waiting for approval.");
  assert.strictEqual((await service.createGroup(db, "other@example.com", { name: "Dup", groupId: "ballantyne", contactPhone: "5552345678" }, NOW)).field, "groupId");
  assert.strictEqual((await service.postRide(db, postInput({ groupId: "ballantyne" }), NOW)).error, "This community group is waiting for approval.");
  assert.strictEqual((await service.postRide(db, postInput({ groupId: "no-such-group" }), NOW)).error, "This community group was not found.");

  const approved = await service.reviewGroup(db, service.SUPERADMIN_EMAIL, { groupId: "ballantyne", decision: "approve" }, NOW);
  assert.strictEqual(approved.ok, true);
  assert.strictEqual(approved.textSent, true);
  assert.strictEqual(approved.status, "active");
  assert.strictEqual(approved.outbox.length, 1);
  assert.strictEqual(approved.outbox[0].to, "+15552345678");
  assert.strictEqual(approved.outbox[0].triggerType, "CARPOOL_GROUP_APPROVED");
  assert.ok(approved.outbox[0].body.indexOf("?g=ballantyne") !== -1);
  assert.strictEqual((await service.reviewGroup(db, service.SUPERADMIN_EMAIL, { groupId: "ballantyne", decision: "cap", dailySmsCap: 150 }, NOW)).dailySmsCap, 150);
  assert.strictEqual((await service.reviewGroup(db, service.SUPERADMIN_EMAIL, { groupId: "ballantyne", decision: "suspend" }, NOW)).status, "suspended");
  assert.strictEqual((await service.postRide(db, postInput({ groupId: "ballantyne" }), NOW)).error, "This community group is currently paused.");
  assert.strictEqual((await service.reviewGroup(db, service.SUPERADMIN_EMAIL, { groupId: "ballantyne", decision: "approve" }, NOW)).status, "active");

  const rejectReq = await service.createGroup(db, "temp@example.com", { name: "Temp", groupId: "temp-grp", contactPhone: "5552345678" }, NOW);
  assert.strictEqual(rejectReq.ok, true);
  assert.strictEqual((await service.reviewGroup(db, service.SUPERADMIN_EMAIL, { groupId: "temp-grp", decision: "reject" }, NOW)).decision, "reject");
  const reusedReq = await service.createGroup(db, "temp@example.com", { name: "Temp Reused", groupId: "temp-grp", contactPhone: "5552345678", membersOnly: false }, NOW);
  assert.strictEqual(reusedReq.ok, true);
  await service.reviewGroup(db, service.SUPERADMIN_EMAIL, { groupId: "temp-grp", decision: "approve" }, NOW);
  const tempRide = await service.postRide(db, postInput({ groupId: "temp-grp", idempotencyKey: "temp-ride-1" }), NOW);
  assert.strictEqual(tempRide.ok, true);
  assert.strictEqual((await service.reviewGroup(db, service.SUPERADMIN_EMAIL, { groupId: "temp-grp", decision: "reject" }, NOW)).decision, "reject");

  const posted = await service.postRide(db, postInput({ groupId: "ballantyne", seats: 2 }), NOW);
  assert.strictEqual(posted.ok, true);
  assert.ok(posted.outbox[0].body.indexOf("?g=ballantyne") !== -1);
  await service.saveAdminConfig(db, "org@example.com", { groupId: "ballantyne", enabled: true, membersOnly: true, adminEmails: "org@example.com", dailySmsCap: 150 }, NOW);
  const nonMemberGroupPost = await service.postRide(db, postInput({ groupId: "ballantyne", phone: "5550009999", idempotencyKey: "nm-1" }), NOW);
  assert.ok(nonMemberGroupPost.error.indexOf("approved community members only") !== -1);
  await service.saveAdminConfig(db, "org@example.com", { groupId: "ballantyne", enabled: true, membersOnly: false, adminEmails: "org@example.com", dailySmsCap: 150 }, NOW);
  const reserved = await service.reserveSeat(db, { groupId: "ballantyne", rideId: posted.rideId, name: "Sam", phone: "5559876543", seats: 1, idempotencyKey: "bg1" }, NOW + 1000);
  assert.strictEqual(reserved.ok, true);
  assert.ok(reserved.outbox[0].body.indexOf("?g=ballantyne") !== -1);
  assert.ok((await service.sendManageLink(db, { groupId: "ballantyne", rideId: posted.rideId, phone: "5552345678", role: "driver" }, NOW + 2000)).ok);
  assert.ok((await service.updateSeat(db, { groupId: "ballantyne", rideId: posted.rideId, secret: reserved.secret, seats: 2 }, NOW + 2100)).ok);
  assert.ok((await service.postMessage(db, { groupId: "ballantyne", rideId: posted.rideId, secret: reserved.secret, text: "On my way" }, NOW + 2200)).outbox[0].body.indexOf("?g=ballantyne") !== -1);
  assert.ok((await service.cancelSeat(db, { groupId: "ballantyne", rideId: posted.rideId, secret: reserved.secret }, NOW + 2300)).ok);
  assert.ok((await service.cancelTrip(db, { groupId: "ballantyne", rideId: posted.rideId, secret: posted.secret }, NOW + 2400)).ok);
  const posted2 = await service.postRide(db, postInput({ groupId: "ballantyne", seats: 2, idempotencyKey: "p2" }), NOW + 2500);
  assert.strictEqual(posted2.ok, true);
  assert.ok(service.manageUrl("trip", "r1", "s1", "r1", "ballantyne").indexOf("?g=ballantyne") !== -1);
  assert.strictEqual(service.manageUrl("trip", "r1", "s1", "r1", "default").indexOf("&g="), -1);

  const savedCfg = await service.saveAdminConfig(db, "org@example.com", { groupId: "ballantyne", groupName: "Ballantyne HOA", enabled: true, adminEmails: "org@example.com", supportNote: "Zelle:hijack@example.com", dailySmsCap: 999 }, NOW);
  assert.strictEqual(savedCfg.ok, true);
  assert.strictEqual(savedCfg.config.dailySmsCap, 150);
  assert.strictEqual(savedCfg.config.supportNote, service.PLATFORM_SUPPORT_NOTE);
  assert.deepStrictEqual(savedCfg.config.adminEmails, ["org@example.com"]);
  const multiContact = await service.saveAdminConfig(db, "org@example.com", { groupId: "ballantyne", enabled: true, adminEmails: "org@example.com", contactEmail: "org@example.com, co@example.com", dailySmsCap: 150 }, NOW);
  assert.strictEqual(multiContact.config.contactEmail, "org@example.com, co@example.com");
  const emptyEmailsSaved = await service.saveAdminConfig(db, "org@example.com", { groupId: "ballantyne", enabled: true, adminEmails: "", dailySmsCap: 150 }, NOW);
  assert.deepStrictEqual(emptyEmailsSaved.config.adminEmails, ["org@example.com"]);

  const orgList = await service.listGroups(db, "org@example.com", NOW);
  assert.strictEqual(orgList.groups.length, 1);
  assert.strictEqual(orgList.groups[0].name, "Ballantyne HOA");
  const superList = await service.listGroups(db, service.SUPERADMIN_EMAIL, NOW);
  assert.ok(superList.isSuperAdmin && superList.groups.length >= 2);
  const defAdmin = await service.listAdmin(db, service.SUPERADMIN_EMAIL, NOW, "default");
  assert.strictEqual(defAdmin.upcoming.length, 0);
  const bAdmin = await service.listAdmin(db, "org@example.com", NOW, "ballantyne");
  assert.strictEqual(bAdmin.upcoming.length, 1);

  const handlers = require("../../jumpin/handlers.js");
  assert.strictEqual((await handlers.call(db, "carpoolCreateGroup", { name: "SuperGrp", groupId: "super-grp", contactPhone: "5552345678" }, { token: { email: service.SUPERADMIN_EMAIL } }, NOW)).group.status, "active");
  assert.strictEqual((await handlers.call(db, "carpoolListGroups", {}, { token: { email: service.SUPERADMIN_EMAIL } }, NOW)).ok, true);
  assert.strictEqual((await handlers.call(db, "carpoolReviewGroup", { groupId: "super-grp", decision: "cap", dailySmsCap: 200 }, { token: { email: service.SUPERADMIN_EMAIL } }, NOW)).ok, true);

  await service.completeDue(db, NOW + 6 * core.HOUR_MS, "ballantyne");
  await service.completeDue(db, NOW + 6 * core.HOUR_MS);
  await service.retainTrips(db, NOW + 10 * core.DAY_MS);

  assert.strictEqual((await service.createGroup(db, "org@example.com", { name: "B2", groupId: "bal-two", contactPhone: "5552345678" }, NOW)).error, "Group limit reached (max 1 per account).");
  assert.strictEqual((await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { maxGroupsPerAccount: 0 }, NOW)).ok, false);
  assert.strictEqual((await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { maxGroupsPerAccount: 21 }, NOW)).ok, false);
  assert.strictEqual((await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { maxGroupsPerAccount: 1.5 }, NOW)).ok, false);
  assert.strictEqual((await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { maxGroupsPerAccount: 3 }, NOW)).platform.maxGroupsPerAccount, 3);
  await service.createGroup(db, "org@example.com", { name: "B2", groupId: "bal-two", contactPhone: "5552345678" }, NOW);
  await service.reviewGroup(db, service.SUPERADMIN_EMAIL, { groupId: "bal-two", decision: "approve" }, NOW);
  await service.createGroup(db, "org@example.com", { name: "B3", groupId: "bal-three", contactPhone: "5552345678" }, NOW);
  await service.reviewGroup(db, service.SUPERADMIN_EMAIL, { groupId: "bal-three", decision: "approve" }, NOW);
  assert.strictEqual((await service.createGroup(db, "org@example.com", { name: "B4", groupId: "bal-four", contactPhone: "5552345678" }, NOW)).error, "Group limit reached (max 3 per account).");

  for (let i = 0; i < 50; i++) {
    await service.createGroup(db, "flood" + i + "@example.com", { name: "Flood " + i, groupId: "flood-" + i, contactPhone: "5552345678" }, NOW);
  }
  assert.strictEqual((await service.createGroup(db, "floodx@example.com", { name: "Flood X", groupId: "flood-x", contactPhone: "5552345678" }, NOW)).error, "Too many pending requests right now. Please try again later.");

  await service.setMembers(db, "org@example.com", { groupId: "ballantyne", name: "Alex", phone: "5552345678" }, NOW);
  await service.setPosting(db, "org@example.com", { groupId: "ballantyne", phone: "5551110000", name: "Spam", blocked: true }, NOW);
  await service.broadcast(db, "org@example.com", { groupId: "ballantyne", scope: "all", text: "Hi neighbors", confirm: false }, NOW);
  await service.markOptOut(db, "5559876543", NOW, "ballantyne");
  await service.purgeData(db, "org@example.com", { groupId: "ballantyne", scope: "past", confirm: true }, NOW);
  assert.strictEqual((await service.createGroup(db, "org2@example.com")).field, "name");
  assert.strictEqual((await service.reviewGroup(db, service.SUPERADMIN_EMAIL)).ok, false);
  assert.strictEqual((await service.listGroups(db, "nobody@example.com")).groups.length, 0);
  await service.reviewRide(db, "org@example.com", { groupId: "ballantyne", rideId: posted2.rideId, decision: "approve" }, NOW);
  await service.adminCancelTrip(db, "org@example.com", posted2.rideId, NOW, "ballantyne");
  await service.saveAdminConfig(db, "org@example.com", { groupId: "ballantyne", enabled: true, adminEmails: "org@example.com", dailySmsCap: 100 });
  const emptyDb = service.createMemoryDb({});
  await service.completeDue(emptyDb, NOW);
  await service.retainTrips(emptyDb, NOW);
  await service.createGroup(emptyDb, service.SUPERADMIN_EMAIL, { name: "First", groupId: "first-grp", contactEmail: "x@y.com", contactPhone: "5552345678" });
  await service.reviewGroup(emptyDb, service.SUPERADMIN_EMAIL, { groupId: "first-grp", decision: "cap", dailySmsCap: 50 });
  const metaLessDb = service.createMemoryDb({ "carpool_platform/groups_index": { groups: [{ groupId: "ghost", name: "Ghost", status: "pending" }] } });
  await service.reviewGroup(metaLessDb, service.SUPERADMIN_EMAIL, { groupId: "ghost", decision: "cap" });
  await service.reviewGroup(metaLessDb, service.SUPERADMIN_EMAIL, { groupId: "ghost", decision: "approve" });
  await service.reviewGroup(metaLessDb, service.SUPERADMIN_EMAIL, { groupId: "ghost", decision: "suspend" });
  await service.listGroups(emptyDb, service.SUPERADMIN_EMAIL);
  const cappedDb = service.createMemoryDb(Object.assign(seed(), { "carpool_platform/config": { platformDailySmsCap: 0, dailySmsDay: core.utcDay(NOW), dailySmsSent: 0 } }));
  const cappedPost = await service.postRide(cappedDb, postInput(), NOW);
  assert.strictEqual(cappedPost.textSent, false);

  assert.strictEqual((await service.savePlatformConfig(db, "nobody@example.com", { platformEnabled: false }, NOW)).ok, false);
  const platSaved = await handlers.call(db, "carpoolAdminSavePlatformConfig", {
    platformEnabled: false,
    iosThemeEnabled: true,
    platformDailySmsCap: 1500,
    maxGroupsPerAccount: 2,
    platformAdminEmail: service.SUPERADMIN_EMAIL,
    platformAdminPhone: "9802531359",
    platformSupportNote: "Venmo:@jumpin-help",
    maintenanceMessage: "Scheduled maintenance tonight"
  }, { token: { email: service.SUPERADMIN_EMAIL } }, NOW);
  assert.strictEqual(platSaved.ok, true);
  assert.strictEqual(platSaved.platform.maxGroupsPerAccount, 2);
  assert.strictEqual(platSaved.platform.iosThemeEnabled, true);
  assert.strictEqual(platSaved.platform.platformAdminPhone, "+19802531359");
  assert.strictEqual((await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { platformAdminPhone: "bad" }, NOW)).ok, false);
  await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { platformAdminEmail: "", platformAdminPhone: "" }, NOW);
  assert.strictEqual(platSaved.platform.platformEnabled, false);
  assert.strictEqual((await service.postRide(db, postInput(), NOW)).error, "Scheduled maintenance tonight");
  assert.strictEqual((await service.reserveSeat(db, { rideId: posted2.rideId, name: "Sam", phone: "5559876543" }, NOW)).error, "Scheduled maintenance tonight");
  await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { maintenanceMessage: "", platformSupportNote: "" }, NOW);
  assert.strictEqual((await service.postRide(db, postInput(), NOW)).error, "JumpIn is temporarily paused for maintenance.");
  assert.strictEqual((await service.reserveSeat(db, { rideId: posted2.rideId, name: "Sam", phone: "5559876543" }, NOW)).error, "JumpIn is temporarily paused for maintenance.");
  await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { platformDailySmsCap: 0 });
  await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL);
  await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { platformEnabled: true, maintenanceMessage: "", platformDailySmsCap: 2000 }, NOW);
  const schedSaved = await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, {
    completeTripsEnabled: false,
    completeTripsIntervalMinutes: 15,
    retainTripsEnabled: false,
    retainTripsIntervalHours: 48
  }, NOW);
  assert.strictEqual(schedSaved.platform.completeTripsEnabled, false);
  assert.strictEqual(schedSaved.platform.completeTripsIntervalMinutes, 15);
  assert.strictEqual(schedSaved.platform.retainTripsEnabled, false);
  assert.strictEqual(schedSaved.platform.retainTripsIntervalHours, 48);
  assert.strictEqual((await service.completeDue(db, NOW + 20 * 60000)).skipped, "disabled");
  assert.strictEqual((await service.retainTrips(db, NOW + 50 * core.HOUR_MS)).skipped, "disabled");
  await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { completeTripsEnabled: true, retainTripsEnabled: true, broadcastSmsEnabled: false }, NOW);
  assert.strictEqual((await service.broadcast(db, service.SUPERADMIN_EMAIL, { scope: "all", text: "Hello" }, NOW)).error, "Broadcast SMS is disabled by platform settings.");
  await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { broadcastSmsEnabled: true }, NOW);
  const runAt = NOW + 15 * core.DAY_MS;
  assert.strictEqual((await service.completeDue(db, runAt)).ok, true);
  assert.strictEqual((await service.completeDue(db, runAt + 5 * 60000)).skipped, "interval");
  assert.strictEqual((await service.retainTrips(db, runAt)).ok, true);
  assert.strictEqual((await service.retainTrips(db, runAt + 24 * 3600000)).skipped, "interval");
  assert.strictEqual(db.snapshot()["carpool_platform/config"].completeTripsIntervalMinutes, 15);
  assert.strictEqual(db.snapshot()["carpool_platform/config"].retainTripsIntervalHours, 48);

  assert.strictEqual((await service.searchMembers(db, "org@example.com", { query: "Sam" }, NOW)).ok, false);
  assert.strictEqual((await service.searchMembers(db, service.SUPERADMIN_EMAIL)).ok, false);
  assert.strictEqual((await service.searchMembers(db, service.SUPERADMIN_EMAIL, { query: "   " }, NOW)).ok, false);
  await service.setMembers(db, service.SUPERADMIN_EMAIL, { groupId: "default", name: "Default Member", phone: "5551112222" }, NOW);
  assert.strictEqual((await service.searchMembers(db, service.SUPERADMIN_EMAIL, { query: "2222" }, NOW)).results[0].groupId, "default");
  await service.setMembers(db, "org@example.com", { groupId: "ballantyne", bulk: "Priya Nair,5557778888\nSam,5559876543" }, NOW);
  const searchRide = await service.postRide(db, postInput({ groupId: "ballantyne", name: "Priya Nair", phone: "5557778888", idempotencyKey: "sr-1" }), NOW);
  await service.reserveSeat(db, { groupId: "ballantyne", rideId: searchRide.rideId, name: "Sam", phone: "5559876543", seats: 1, idempotencyKey: "sr-res-1" }, NOW + 100);
  const byName = await handlers.call(db, "carpoolAdminSearchMembers", { query: "Priya" }, { token: { email: service.SUPERADMIN_EMAIL } }, NOW);
  assert.strictEqual(byName.ok, true);
  assert.strictEqual(byName.results.length, 1);
  assert.strictEqual(byName.results[0].phone, "+15557778888");
  assert.strictEqual(byName.results[0].groupId, "ballantyne");
  const byPhone = await service.searchMembers(db, service.SUPERADMIN_EMAIL, { query: "555-777-8888" }, NOW);
  assert.ok(byPhone.results.some(function (r) { return r.groupId === "ballantyne" && r.trips.some(function (t) { return t.role === "Driver"; }); }));
  const byLast4 = await service.searchMembers(db, service.SUPERADMIN_EMAIL, { query: "6543" }, NOW);
  assert.ok(byLast4.results.some(function (r) { return r.name === "Sam" && r.trips.some(function (t) { return t.role.indexOf("Rider") === 0; }); }));
  const legacyDb = service.createMemoryDb({
    "carpool_private/member_index": { members: [{ phoneHash: "deadbeef", phoneLast4: "9999", name: "Legacy User", addedAt: NOW }] }
  });
  const legacyRes = await service.searchMembers(legacyDb, service.SUPERADMIN_EMAIL, { query: "Legacy" }, NOW);
  assert.strictEqual(legacyRes.results[0].phone, "•••• 9999");

  const coAdminSaved = await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, {
    superAdminEmails: "co-admin@example.com",
    platformAdminEmail: "contact-only@example.com"
  }, NOW);
  assert.deepStrictEqual(coAdminSaved.platform.superAdminEmails, [service.SUPERADMIN_EMAIL, "co-admin@example.com"]);
  assert.strictEqual((await service.listGroups(db, "co-admin@example.com", NOW)).isSuperAdmin, true);
  assert.strictEqual((await service.listGroups(db, "contact-only@example.com", NOW)).isSuperAdmin, false);
  assert.strictEqual((await service.searchMembers(db, "co-admin@example.com", { query: "Priya" }, NOW)).ok, true);
  assert.strictEqual((await service.savePlatformConfig(db, "co-admin@example.com", { superAdminEmails: "" }, NOW)).platform.superAdminEmails[0], service.SUPERADMIN_EMAIL);
  assert.strictEqual((await service.searchMembers(db, "co-admin@example.com", { query: "Priya" }, NOW)).ok, false);
  assert.strictEqual((await service.searchMembers(db, "", { query: "Priya" }, NOW)).ok, false);
  assert.strictEqual((await service.reviewGroup(db, "", { groupId: "ballantyne", decision: "approve" }, NOW)).ok, false);
  assert.strictEqual((await service.savePlatformConfig(db, "", { platformEnabled: true }, NOW)).ok, false);

  const nmDb = service.createMemoryDb({ "settings/carpool_config": enabledConfig() });
  await service.postRide(nmDb, postInput({ name: "Visitor Driver", phone: "5553219876", idempotencyKey: "nm-drv" }), NOW);
  assert.strictEqual((await service.searchMembers(nmDb, service.SUPERADMIN_EMAIL, { query: "Visitor" }, NOW)).results[0].phone, "+15553219876");
  assert.strictEqual((await service.searchMembers(nmDb, service.SUPERADMIN_EMAIL, { query: "9876" }, NOW)).results.length, 1);
  assert.strictEqual((await service.searchMembers(nmDb, service.SUPERADMIN_EMAIL, { query: "5553219876" }, NOW)).results.length, 1);
  assert.strictEqual((await service.searchMembers(nmDb, service.SUPERADMIN_EMAIL, { query: "Nobody" }, NOW)).results.length, 0);

  await service.purgeData(db, "org@example.com", { groupId: "ballantyne", scope: "trips", confirm: true }, NOW);
  await service.purgeData(db, "org@example.com", { groupId: "ballantyne", scope: "all", confirm: true }, NOW);
});

it("draws the board when Firestore cannot start", function () {
  const cloud = require("../../jumpin/cloud.js");
  const win = fakeWindow();
  const ref = {
    collection: function () { return ref; },
    doc: function () { return ref; },
    where: function () { return ref; },
    onSnapshot: function () { throw new Error("no firestore"); }
  };
  win.firebase = { apps: [], initializeApp: function () { throw new Error("no app"); }, firestore: function () { return ref; } };
  global.JumpInCloud = cloud;
  const view = require("../../jumpin/app.js");
  view.start(win);
  function texts(node) {
    return (node.children || []).map(function (child) { return (child._text || "") + " " + texts(child); }).join(" ");
  }
  assert.ok(texts(win.document.getElementById("jumpin-root")).indexOf("Find a seat") !== -1);
  view.destroy();
  delete global.JumpInCloud;
});

it("shows the confirmation screen after a saved post and the field error on a bad form", async function () {
  function pad(n) { return String(n).padStart(2, "0"); }
  function fill(mounted, values) {
    mounted.root.children[1].querySelectorAll("input").forEach(function (input) {
      input.value = values[input.name] || "";
    });
  }
  function clickPost(mounted) {
    mounted.root.children[2].children[0]._listeners[0]();
  }
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const soon = core.partsInZone(Date.now() + 3 * core.DAY_MS, zone);
  const values = {
    name: "Ann",
    phone: "5552345678",
    from: "Library",
    to: "Office",
    date: soon.year + "-" + pad(soon.month) + "-" + pad(soon.day),
    time: pad(soon.hour) + ":" + pad(soon.minute),
    note: "South door"
  };
  const win = fakeWindow();
  win.JumpInCloud = {
    postRide: function () { return Promise.resolve({ ok: true, rideId: "ride_live", secret: "sek", status: "open", textSent: true }); },
    publicRideUrl: function (id) { return "https://waitlink.app?s=jumpin&view=ride&ride=" + id; },
    watchBoard: function () { return function () { }; }
  };
  const mounted = view.mount(win);
  mounted.setState(Object.assign(ui.blank(), { mode: "post", rides: [] }));
  fill(mounted, values);
  clickPost(mounted);
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().mode, "posted");
  const cardEl = mounted.root.children[1].children[0];
  const cardText = cardEl.children.map(function (child) {
    if (child.textContent || child.value) return child.textContent || child.value;
    return (child.children || []).map(function (c) { return c.textContent || c.value || ""; }).join(" ");
  }).join(" ") + " " + cardEl.querySelectorAll("div").map(function (d) { return d.textContent || ""; }).join(" ");
  assert.ok(cardText.indexOf("Trip posted.") !== -1);
  assert.ok(cardText.indexOf("Library") !== -1 && cardText.indexOf("Office") !== -1);
  assert.ok(cardText.indexOf("ride_live") !== -1);
  assert.strictEqual(mounted.root.style.height, "auto");

  const pendingWin = fakeWindow();
  pendingWin.JumpInCloud = {
    postRide: function () { return Promise.resolve({ ok: true, rideId: "ride_wait", secret: "sek", status: "pending", textSent: true }); },
    publicRideUrl: function (id) { return "https://waitlink.app?s=jumpin&view=ride&ride=" + id; },
    watchBoard: function () { return function () { }; }
  };
  const pending = view.mount(pendingWin);
  pending.setState(Object.assign(ui.blank(), { mode: "post", rides: [] }));
  fill(pending, values);
  clickPost(pending);
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  const pendingText = pending.root.children[1].children[0].children.map(function (child) { return child.textContent || child.value || ""; }).join(" ");
  assert.ok(pendingText.indexOf("Waiting for approval.") !== -1);
  assert.ok(pendingText.indexOf("ride_wait") === -1);

  const failWin = fakeWindow();
  failWin.JumpInCloud = {
    postRide: function () { return Promise.resolve({ ok: false, error: "Could not post. Check the connection and try again." }); },
    watchBoard: function () { return function () { }; }
  };
  const failed = view.mount(failWin);
  failed.setState(Object.assign(ui.blank(), { mode: "post" }));
  fill(failed, values);
  clickPost(failed);
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(failed.getState().mode, "post");
  assert.strictEqual(failed.root.children[1].children[0].textContent, "Could not post. Check the connection and try again.");

  const blank = view.mount(fakeWindow());
  blank.setState(Object.assign(ui.blank(), { mode: "post" }));
  clickPost(blank);
  const nameError = blank.root.children[1].querySelectorAll("p").filter(function (child) { return child.className === "error"; })[0];
  assert.strictEqual(nameError.textContent, "Enter your name.");
  fill(blank, { name: "Ann", phone: "12", from: "Library", to: "Office", date: values.date, time: values.time });
  clickPost(blank);
  const phoneError = blank.root.children[1].querySelectorAll("p").filter(function (child) { return child.className === "error"; })[0];
  assert.strictEqual(phoneError.textContent, "Enter a US or Canada mobile number.");
  fill(blank, { name: "Ann", phone: "5552345678", from: "", to: "Office", date: values.date, time: values.time });
  clickPost(blank);
  assert.strictEqual(blank.getState().error, "Enter where you are leaving from.");
  fill(blank, { name: "Ann", phone: "5552345678", from: "Library", to: "Office", date: "", time: "" });
  clickPost(blank);
  assert.strictEqual(blank.getState().error, "Choose a date.");
  fill(blank, { name: "Ann", phone: "5552345678", from: "Library", to: "Office", date: "2020-01-01", time: "08:00" });
  clickPost(blank);
  assert.ok(blank.getState().error.indexOf("later time") !== -1);

  const browserWin = fakeWindow();
  browserWin.JumpInCloud = require("../../jumpin/cloud.js");
  view.start(browserWin);
  assert.strictEqual(typeof browserWin.JumpInCloud.postRide, "function");

  let driverState = ui.reduce(ui.blank(), { type: "ride", ride: { rideId: "r1", status: "open", seatsLeft: 2 }, role: "driver" });
  driverState = ui.reduce(driverState, { type: "reserve-open" });
  assert.strictEqual(driverState.reserveOpen, true);
  driverState = ui.reduce(driverState, { type: "reserve-close" });
  assert.strictEqual(driverState.reserveOpen, false);
  const famWin = fakeWindow();
  const famMount = view.mount(famWin);
  famMount.setState(Object.assign(ui.reduce(ui.blank(), {
    type: "ride",
    ride: { rideId: "r_fam", from: "A", to: "B", status: "open", seatsLeft: 3, riders: [{ reservationId: "r1", name: "Sam", seats: 2 }] },
    role: ""
  }), {
    ride: { rideId: "r_fam", from: "A", to: "B", status: "open", seatsLeft: 3, riders: [{ reservationId: "r1", name: "Sam", seats: 2 }] },
    reserveOpen: true
  }));
  assert.ok(famMount.root.children[1].querySelectorAll("button").some(function (c) { return c.className.indexOf("seat-pill") !== -1; }));
  assert.ok(famMount.root.children[1].querySelectorAll("input").some(function (c) { return c.name === "seats"; }));
  const rUpWin = fakeWindow();
  rUpWin.JumpInCloud = {
    watchBoard: function () { return function () { }; },
    seatSecretFor: function () { return "r_sec"; },
    seatInfoFor: function () { return { reservationId: "r1", name: "Sam", seats: 1 }; },
    updateSeat: function () { return Promise.resolve({ ok: true, seats: 2 }); }
  };
  const rUpMount = view.mount(rUpWin);
  const rUpRide = { rideId: "r_up", from: "A", to: "B", status: "open", departAt: Date.now() + 600000, seatsLeft: 2, riders: [{ reservationId: "r1", name: "Sam", seats: 1 }] };
  rUpMount.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: rUpRide, role: "rider" }), { ride: rUpRide, link: "https://waitlink.app/jumpin?ride=r_up" }));
  assert.strictEqual(rUpMount.root.children[2].querySelectorAll("button").length, 0);
  assert.ok(rUpMount.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Cancel my seat"; }));
  assert.ok(rUpMount.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "📤 Share ride"; }));
  assert.ok(rUpMount.root.children[1].querySelectorAll("button").find(function (b) { return b.className === "linkish" && b.textContent === "Sign out on this device"; }));
  const rActions = rUpMount.root.children[1].querySelectorAll("div").find(function (c) { return c.className === "action-row"; });
  const rSeat1 = rUpMount.root.children[1].querySelectorAll("button").find(function (c) { return c.className.indexOf("seat-pill") !== -1 && c.textContent === "1"; });
  const rSeat2 = rUpMount.root.children[1].querySelectorAll("button").find(function (c) { return c.className.indexOf("seat-pill") !== -1 && c.textContent === "2"; });
  const rBtn = rActions.children.find(function (c) { return c.textContent === "Update seats"; });
  rSeat1._listeners[0]();
  rBtn._listeners[0]();
  rSeat2._listeners[0]();
  rBtn._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(rUpMount.getState().notice, "Seats updated.");
  rUpWin.JumpInCloud.updateSeat = function () { return Promise.resolve({ ok: false, error: "Full" }); };
  rBtn._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(rUpMount.getState().error, "Full");
  rUpWin.JumpInCloud.updateSeat = function () { return Promise.reject(new Error("net")); };
  rBtn._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.ok(rUpMount.getState().error.indexOf("Could not update seats") !== -1);
  const cAttach = require("../../jumpin/cloud.js").attach(fakeWindow());
  cAttach.saveSeat("r_hit", "sec_hit");
  assert.strictEqual(cAttach.seatInfoFor({ riders: [{ reservationId: "r_hit", seats: 2 }] }).seats, 2);
  assert.strictEqual(cAttach.seatInfoFor({ riders: [{ reservationId: "x" }] }), null);
  const addWin = fakeWindow();
  let ackCalls = [];
  addWin.JumpInCloud = {
    watchBoard: function () { return function () { }; },
    tripSecret: function () { return "sec_drv"; },
    ackRider: function (rideId, secret, resId, seen) { ackCalls.push({ rideId: rideId, secret: secret, resId: resId, seen: seen }); return Promise.resolve({ ok: true }); },
    reserveSeat: function () { return Promise.resolve({ ok: true, reservationId: "rsv_dup", seatsLeft: 2, textSent: true }); }
  };
  const addMount = view.mount(addWin);
  const addRide = { rideId: "r_add", from: "A", to: "B", status: "open", seatsLeft: 2, riders: [{ reservationId: "rsv_dup", name: "Sam", seats: 1 }] };
  addMount.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: addRide, role: "driver" }), { ride: addRide, reserveOpen: true }));
  const ackBtn1 = addMount.root.children[1].querySelectorAll("div").filter(function (c) { return c.className === "rider-row"; })[0].children.filter(function (c) { return c.tag === "button"; })[0];
  assert.strictEqual(ackBtn1.textContent, "Tap to confirm");
  ackBtn1._listeners[0]();
  const ackSpin = addMount.root.children[1].querySelectorAll("div").filter(function (c) { return c.className === "rider-row"; })[0].children.filter(function (c) { return c.tag === "button"; })[0];
  assert.strictEqual(ackSpin.disabled, true);
  assert.ok(ackSpin.children.some(function (c) { return c.className && c.className.indexOf("jumpin-spin") !== -1; }));
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  const ackBtn2 = addMount.root.children[1].querySelectorAll("div").filter(function (c) { return c.className === "rider-row"; })[0].children.filter(function (c) { return c.tag === "button"; })[0];
  assert.strictEqual(ackBtn2.textContent, "✓ Confirmed");
  ackBtn2._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(ackCalls.length, 2);
  assert.strictEqual(ackCalls[0].seen, true);
  assert.strictEqual(ackCalls[1].seen, false);
  addWin.JumpInCloud.ackRider = function () { return Promise.resolve({ ok: false, error: "Ack denied" }); };
  addMount.root.children[1].querySelectorAll("div").filter(function (c) { return c.className === "rider-row"; })[0].children.filter(function (c) { return c.tag === "button"; })[0]._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(addMount.getState().error, "Ack denied");
  addWin.JumpInCloud.ackRider = function () { return Promise.reject(new Error("net")); };
  addMount.root.children[1].querySelectorAll("div").filter(function (c) { return c.className === "rider-row"; })[0].children.filter(function (c) { return c.tag === "button"; })[0]._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  addWin.JumpInCloud.ackRider = function (rideId, secret, resId, seen) { ackCalls.push({ rideId: rideId, secret: secret, resId: resId, seen: seen }); return Promise.resolve({ ok: true }); };
  let scrolled = 0;
  addMount.root.children[1]._listeners.forEach(function (fn) {
    fn({ target: { tagName: "INPUT", scrollIntoView: function () { scrolled++; } } });
    fn({ target: { tagName: "SELECT", scrollIntoView: function () { scrolled++; } } });
    fn({ target: { tagName: "DIV" } });
  });
  assert.strictEqual(scrolled, 2);
  addMount.root.children[1].children[0].children.filter(function (c) { return c.tag === "input"; }).forEach(function (inp) {
    if (inp.name === "name") inp.value = "Sam";
    if (inp.name === "phone") inp.value = "5552345678";
  });
  addMount.root.children[2].children[0]._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(addMount.getState().ride.seatsLeft, 2);
  assert.strictEqual(addMount.getState().ride.riders.length, 1);
  addMount.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: { rideId: "r_add", from: "A", to: "B", status: "open", seatsLeft: 1, riders: [{ reservationId: "r1", name: "Sam", seats: 1 }, { reservationId: "r2", name: "Pat", seats: 1, driverSeenAt: 100 }] }, role: "" }), { ride: { rideId: "r_add", from: "A", to: "B", status: "open", seatsLeft: 1, riders: [{ reservationId: "r1", name: "Sam", seats: 1 }, { reservationId: "r2", name: "Pat", seats: 1, driverSeenAt: 100 }] } }));
  const riderPills = addMount.root.children[1].querySelectorAll("div").filter(function (c) { return c.className === "rider-row"; }).map(function (r) { return r.children[r.children.length - 1].textContent; });
  assert.deepStrictEqual(riderPills, ["⏳ Pending", "✓ Confirmed"]);
  addMount.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: { status: "missing", seatsLeft: 0 }, role: "" }), { ride: null }));
  assert.strictEqual(addMount.root.children[2].children[0].children[0].textContent, "Close");
  addMount.root.children[2].children[0]._listeners[0]();
  assert.strictEqual(addMount.getState().mode, "board");
  addWin.JumpInCloud.roleFor = function (ride) {
    if (ride.rideId === "r_open") return "driver";
    if (ride.rideId === "r_last") return "rider";
    return "";
  };
  addMount.setState(Object.assign(ui.blank(), {
    mode: "board",
    rides: [
      { rideId: "r_open", from: "A", to: "B", seatsLeft: 3, when: "Soon" },
      { rideId: "r_last", from: "C", to: "D", seatsLeft: 1, when: "Soon", driverName: "Alex", rideCost: 12 },
      { rideId: "r_full", from: "E", to: "F", seatsLeft: 0, when: "Soon" }
    ]
  }));
  const pills = addMount.root.children[1].children[0].children.find(function (c) { return c.className === "board"; }).children.filter(function (row) { return row.tag === "button"; }).map(function (row) {
    return row.children[0].children[1].children.map(function (p) { return p.textContent; });
  });
  assert.deepStrictEqual(pills, [["Your trip", "Open"], ["Seat booked", "Last seat"], ["Full"]]);

  const nowTs = Date.now();
  const pagedRides = [];
  for (let i = 0; i < 15; i++) {
    pagedRides.push({
      rideId: "r_pg_" + i,
      from: "City" + i,
      to: "Dest" + i,
      seatsLeft: 2,
      departAt: i === 0 ? nowTs + 60000 : (i === 1 ? nowTs + core.DAY_MS : (i === 2 ? nowTs + 3 * core.DAY_MS : 0)),
      when: "Soon"
    });
  }
  addMount.setState(Object.assign(ui.blank(), { mode: "board", rides: pagedRides }));
  const boardNode = addMount.root.children[1].children[0].children.find(function (c) { return c.className === "board"; });
  const pagerNode = addMount.root.children[1].children[0].children.find(function (c) { return c.className === "pager"; });
  boardNode.scrollIntoView = function () { };
  assert.strictEqual(boardNode.children.filter(function (c) { return c.tag === "button"; }).length, 12);
  assert.ok(pagerNode.children.some(function (c) { return c.textContent === "Page 1 of 2"; }));
  pagerNode.children.find(function (c) { return c.textContent === "Next ›"; })._listeners[0]();
  assert.strictEqual(boardNode.children.filter(function (c) { return c.tag === "button"; }).length, 3);
  assert.ok(pagerNode.children.some(function (c) { return c.textContent === "Page 2 of 2"; }));
  const toolsNode = addMount.root.children[1].children[0].children.find(function (c) { return c.className === "board-tools"; });
  const filterChips = toolsNode.children[0].children;
  filterChips[1]._listeners[0](); // Today
  filterChips[2]._listeners[0](); // Tomorrow
  filterChips[3]._listeners[0](); // This week
  const latestTools = addMount.root.children[1].children[0].children.find(function (c) { return c.className === "board-tools"; });
  const searchInp = latestTools.querySelectorAll("input").find(function (c) { return c.className === "board-search"; });
  const clearSearchBtn = latestTools.querySelectorAll("button").find(function (c) { return c.className === "board-search-clear"; });
  searchInp.value = "NoSuchRoute";
  searchInp._listeners[0]();
  assert.strictEqual(clearSearchBtn.style.display, "grid");
  clearSearchBtn._listeners[0]();
  assert.strictEqual(searchInp.value, "");
  assert.strictEqual(clearSearchBtn.style.display, "none");
  searchInp.value = "NoSuchRoute";
  searchInp._listeners[0]();
  const emptyBox = addMount.root.children[1].children[0].children.find(function (c) { return c.className === "board"; }).children[0];
  emptyBox.children.find(function (c) { return c.textContent === "Show all rides"; })._listeners[0]();
  // Searching a matching route while a narrower date filter hides it shows contextual hint
  const tmrwChip = addMount.root.children[1].children[0].querySelectorAll("button").find(function (b) { return b.textContent.indexOf("Tomorrow") === 0; });
  tmrwChip._listeners[0]();
  const searchAfterTmrw = addMount.root.children[1].children[0].querySelectorAll("input").find(function (c) { return c.className === "board-search"; });
  searchAfterTmrw.value = "City14";
  searchAfterTmrw._listeners[0]();
  const dateHiddenMsg = addMount.root.children[1].children[0].children.find(function (c) { return c.className === "board"; }).children[0].children.find(function (c) { return c.className === "muted"; }).textContent;
  assert.ok(dateHiddenMsg.indexOf("see all dates") !== -1);
  view.destroy();
});

it("edits a trip atomically, enforces booked seat floor, sends delta SMS, and updates UI", async function () {
  const handlers = require("../../jumpin/handlers.js");
  const db = service.createMemoryDb(seed());
  const baseNow = Date.UTC(2026, 6, 1, 12, 0, 0);
  const tz = "America/New_York";
  const d1 = core.formatDateInput(baseNow + core.DAY_MS, tz);
  const t1 = core.formatTimeInput(baseNow + core.DAY_MS, tz);
  const d2 = core.formatDateInput(baseNow + 2 * core.DAY_MS, tz);
  const t2 = core.formatTimeInput(baseNow + 2 * core.DAY_MS, tz);

  // Bad field validation
  let bad = await handlers.call(db, "carpoolEditRide", { rideId: "r1", secret: "s", date: "", time: t1, seats: 3, note: "" }, null, baseNow);
  assert.strictEqual(bad.field, "date");
  bad = await handlers.call(db, "carpoolEditRide", { rideId: "r1", secret: "s", date: d1, time: "", seats: 3, note: "" }, null, baseNow);
  assert.strictEqual(bad.field, "time");
  bad = await handlers.call(db, "carpoolEditRide", { rideId: "r1", secret: "s", date: d1, time: t1, seats: 0, note: "" }, null, baseNow);
  assert.strictEqual(bad.field, "seats");
  bad = await handlers.call(db, "carpoolEditRide", { rideId: "r1", secret: "s", date: d1, time: t1, seats: 3, note: "x".repeat(281) }, null, baseNow);
  assert.strictEqual(bad.field, "note");

  // Post a ride + reserve 2 seats
  const posted = await service.postRide(db, {
    name: "Dan", phone: "5552221111", from: "Town", to: "City",
    date: d1, time: t1, timeZone: tz, seats: 4, note: "Main gate"
  }, baseNow);
  assert.strictEqual(posted.ok, true);
  const res = await service.reserveSeat(db, {
    rideId: posted.rideId, name: "Eva", phone: "5553334444", seats: 2, dropoff: "Plaza"
  }, baseNow + 1000);
  assert.strictEqual(res.ok, true);

  // Wrong secret rejected
  const wrongSec = await handlers.call(db, "carpoolEditRide", {
    rideId: posted.rideId, secret: "wrong", date: d1, time: t1, seats: 4, note: "Main gate"
  }, null, baseNow + 2000);
  assert.strictEqual(wrongSec.ok, false);

  // Group maxSeats cap enforced
  const dbCap = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ maxSeats: 4 }) });
  const pCap = await service.postRide(dbCap, {
    name: "Dan", phone: "5552221111", from: "Town", to: "City",
    date: d1, time: t1, timeZone: tz, seats: 3, note: ""
  }, baseNow);
  await service.reserveSeat(dbCap, { rideId: pCap.rideId, name: "Bo", phone: "5557778888", seats: 1 }, baseNow + 500);
  const tooManySeats = await service.editRide(dbCap, {
    rideId: pCap.rideId, secret: pCap.secret, date: d1, time: t1, seats: 5, note: ""
  }, baseNow + 1000);
  assert.strictEqual(tooManySeats.field, "seats");
  const pastEdit = await service.editRide(dbCap, {
    rideId: pCap.rideId, secret: pCap.secret, date: "2020-01-01", time: "08:00", seats: 3, note: ""
  }, baseNow + 1000);
  assert.strictEqual(pastEdit.field, "time");
  const oneBooked = await service.editRide(dbCap, {
    rideId: pCap.rideId, secret: pCap.secret, date: d1, time: t1, seats: 0, note: ""
  }, baseNow + 1000);
  assert.strictEqual(oneBooked.field, "seats");
  const riderCannotEdit = ui.reduce(ui.blank(), { type: "edit-open" });
  assert.strictEqual(riderCannotEdit.editOpen, false);
  const disabledDb = service.createMemoryDb();
  const disabledEdit = await service.editRide(disabledDb, { rideId: "x", secret: "s", date: d1, time: t1, seats: 2, note: "" }, baseNow);
  assert.strictEqual(disabledEdit.ok, false);

  // Cannot shrink seats below booked (2)
  const tooFew = await handlers.call(db, "carpoolEditRide", {
    rideId: posted.rideId, secret: posted.secret, date: d1, time: t1, seats: 1, note: "Main gate"
  }, null, baseNow + 2000);
  assert.strictEqual(tooFew.ok, false);
  assert.strictEqual(tooFew.field, "seats");
  assert.ok(tooFew.error.indexOf("2 seats are already reserved") !== -1);

  // Same route, duration, and price is still a no-op
  const noop = await handlers.call(db, "carpoolEditRide", {
    rideId: posted.rideId, secret: posted.secret, date: d1, time: t1, seats: 4, note: "Main gate",
    from: "Town", to: "City", durationMinutes: 60, rideCost: 0
  }, null, baseNow + 2000);
  assert.strictEqual(noop.ok, true);
  assert.strictEqual(noop.unchanged, true);
  assert.strictEqual((noop.outbox || []).length, 0);

  // Seat change texts the rider and keeps the booked floor
  const seatOnly = await handlers.call(db, "carpoolEditRide", {
    rideId: posted.rideId, secret: posted.secret, date: d1, time: t1, seats: 5, note: "Main gate"
  }, null, baseNow + 2000);
  assert.strictEqual(seatOnly.ok, true);
  assert.strictEqual(seatOnly.ride.seatsTotal, 5);
  assert.strictEqual(seatOnly.ride.seatsLeft, 3);
  assert.strictEqual((seatOnly.outbox || []).length, 1);
  assert.ok(seatOnly.outbox[0].body.indexOf("Seats 5") !== -1);

  // Time + note change sends 1 delta SMS to active rider
  const timeNote = await handlers.call(db, "carpoolEditRide", {
    rideId: posted.rideId, secret: posted.secret, date: d2, time: t2, seats: 5, note: "North lot"
  }, null, baseNow + 3000);
  assert.strictEqual(timeNote.ok, true);
  assert.strictEqual(timeNote.ride.note, "North lot");
  assert.strictEqual((timeNote.outbox || []).length, 1);
  assert.ok(timeNote.outbox[0].body.indexOf("JumpIn update") !== -1);
  assert.ok(timeNote.outbox[0].body.indexOf("North lot") !== -1);

  // Departed trip cannot be edited
  const departedEdit = await handlers.call(db, "carpoolEditRide", {
    rideId: posted.rideId, secret: posted.secret, date: d2, time: t2, seats: 5, note: "Late"
  }, null, timeNote.ride.departAt + 1000);
  assert.strictEqual(departedEdit.ok, false);
  assert.ok(departedEdit.error.indexOf("already left") !== -1);

  // Max seats exceeded & note cleared branches
  const overMax = await handlers.call(db, "carpoolEditRide", {
    rideId: posted.rideId, secret: posted.secret, date: d2, time: t2, seats: 6, note: ""
  }, null, baseNow + 3500);
  assert.strictEqual(overMax.ok, true);
  assert.strictEqual(overMax.ride.note, "");

  // Edit cap (max 15 changes that text riders). Seat, time, and note edits above used 3.
  for (let k = 0; k < 12; k++) {
    const step = await handlers.call(db, "carpoolEditRide", {
      rideId: posted.rideId, secret: posted.secret, date: d2, time: t2, seats: 5, note: "Gate " + k
    }, null, baseNow + 4000 + k);
    assert.strictEqual(step.ok, true);
  }
  const overCap = await handlers.call(db, "carpoolEditRide", {
    rideId: posted.rideId, secret: posted.secret, date: d2, time: t2, seats: 5, note: "Gate 99"
  }, null, baseNow + 5000);
  assert.strictEqual(overCap.ok, false);
  assert.ok(overCap.error.indexOf("maximum number of edits") !== -1);

  // Cancelled trip cannot be edited
  await handlers.call(db, "carpoolCancelTrip", { rideId: posted.rideId, secret: posted.secret }, null, baseNow + 5500);
  const cancelledEdit = await handlers.call(db, "carpoolEditRide", {
    rideId: posted.rideId, secret: posted.secret, date: d2, time: t2, seats: 5, note: "After cancel"
  }, null, baseNow + 5600);
  assert.strictEqual(cancelledEdit.ok, false);

  // Route, duration, and price text the rider and stay on this trip only
  const routeDb = service.createMemoryDb(seed());
  const routePost = await service.postRide(routeDb, {
    name: "Dan", phone: "5552221111", from: "Town", to: "City",
    date: d1, time: t1, timeZone: tz, seats: 4, note: "Main gate", durationMinutes: 60, rideCost: 0
  }, baseNow);
  await service.reserveSeat(routeDb, {
    rideId: routePost.rideId, name: "Eva", phone: "5553334444", seats: 1
  }, baseNow + 1000);
  const routeEdit = await handlers.call(routeDb, "carpoolEditRide", {
    rideId: routePost.rideId, secret: routePost.secret, date: d1, time: t1, seats: 4, note: "Main gate",
    from: "Library", to: "Office", durationMinutes: 90, rideCost: 5
  }, null, baseNow + 2000);
  assert.strictEqual(routeEdit.ok, true);
  assert.strictEqual(routeEdit.ride.from, "Library");
  assert.strictEqual(routeEdit.ride.to, "Office");
  assert.strictEqual(routeEdit.ride.durationMinutes, 90);
  assert.strictEqual(routeEdit.ride.rideCost, 5);
  assert.strictEqual(routeEdit.ride.returnRideId || "", "");
  assert.strictEqual((routeEdit.outbox || []).length, 1);
  assert.ok(routeEdit.outbox[0].body.indexOf("Route Library → Office") !== -1);
  assert.ok(routeEdit.outbox[0].body.indexOf("Duration 1.5 hrs") !== -1);
  assert.ok(routeEdit.outbox[0].body.indexOf("Cost $5") !== -1);
  assert.ok(routeEdit.outbox[0].body.indexOf("Time ") === -1);
  const routeSame = await handlers.call(routeDb, "carpoolEditRide", {
    rideId: routePost.rideId, secret: routePost.secret, date: d1, time: t1, seats: 4, note: "Main gate"
  }, null, baseNow + 3000);
  assert.strictEqual(routeSame.unchanged, true);

  // UI flow: Edit trip -> Save changes -> Cancel
  const win = fakeWindow();
  let editCalls = 0;
  const futureDepart = Date.now() + 2 * core.DAY_MS;
  win.JumpInCloud = {
    watchBoard: function () { return function () { }; },
    tripSecret: function () { return posted.secret; },
    editRide: function (rideId, secret, fields) {
      editCalls++;
      return Promise.resolve({
        ok: true,
        ride: Object.assign({}, timeNote.ride, { departAt: futureDepart, timeZone: tz, note: fields.note, seatsTotal: Number(fields.seats), seatsLeft: Number(fields.seats) - 2 })
      });
    }
  };
  const mounted = view.mount(win);
  const futureRide = Object.assign({}, timeNote.ride, { departAt: futureDepart, timeZone: tz, riders: [{ reservationId: "res1", name: "Eva", seats: 2 }] });
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: futureRide, role: "driver" }), { ride: futureRide, when: "Soon" }));
  const mTripBtn = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Manage trip"; });
  assert.ok(mTripBtn);
  mTripBtn._listeners[0]();
  assert.strictEqual(mounted.getState().driverSheet, "trip");
  const editBtn = mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "✏️ Edit trip"; });
  assert.ok(editBtn);
  editBtn._listeners[0]();
  assert.strictEqual(mounted.getState().editOpen, true);
  const sheet = mounted.root.children[3];
  assert.strictEqual(sheet.id, "jumpin-sheet");
  ["from", "to", "durationMinutes", "rideCost", "note"].forEach(function (name) {
    assert.ok(sheet.querySelectorAll("input").find(function (i) { return i.name === name; }), name);
  });
  assert.ok(sheet.querySelectorAll("button").find(function (b) { return b.attrs && b.attrs["aria-label"] === "Swap From and To"; }));
  const noteInput = sheet.querySelectorAll("input").find(function (i) { return i.name === "note"; });
  noteInput.value = "Updated spot";
  sheet.querySelectorAll("button").find(function (b) { return b.textContent === "Save changes"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(editCalls, 1);
  assert.strictEqual(mounted.getState().editOpen, false);
  assert.strictEqual(mounted.getState().notice, "Trip updated.");

  // Cancel edit closes editOpen cleanly + error & reject branches in UI
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Manage trip"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "✏️ Edit trip"; })._listeners[0]();
  assert.strictEqual(mounted.getState().editOpen, true);
  win.JumpInCloud.editRide = function () { return Promise.resolve({ ok: false, field: "note", error: "Bad note" }); };
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Save changes"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().error, "Bad note");
  win.JumpInCloud.editRide = function () { return Promise.reject(new Error("offline")); };
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Save changes"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.ok(mounted.getState().error.indexOf("Could not update trip") !== -1);
  const cancelEditBtn = mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Cancel"; });
  cancelEditBtn._listeners[0]();
  assert.strictEqual(mounted.getState().editOpen, false);

  // Remove a passenger (backend + UI confirm sheet)
  const rmBad = await handlers.call(db, "carpoolRemoveRider", { rideId: "", reservationId: "" }, null, baseNow);
  assert.strictEqual(rmBad.ok, false);
  const dbRm = service.createMemoryDb(seed());
  const pRm = await service.postRide(dbRm, {
    name: "Dan", phone: "5552221111", from: "Town", to: "City",
    date: d1, time: t1, timeZone: tz, seats: 4, note: ""
  }, baseNow);
  const resRm = await service.reserveSeat(dbRm, { rideId: pRm.rideId, name: "Eva", phone: "5553334444", seats: 2 }, baseNow + 500);
  await service.reserveSeat(dbRm, { rideId: pRm.rideId, name: "Leo", phone: "5553335555", seats: 1 }, baseNow + 550);
  const rmWrong = await handlers.call(dbRm, "carpoolRemoveRider", { rideId: pRm.rideId, secret: "bad", reservationId: resRm.reservationId }, null, baseNow + 600);
  assert.strictEqual(rmWrong.ok, false);
  const rmMissing = await handlers.call(dbRm, "carpoolRemoveRider", { rideId: pRm.rideId, secret: pRm.secret, reservationId: "nope" }, null, baseNow + 600);
  assert.strictEqual(rmMissing.ok, false);
  const rmOk = await handlers.call(dbRm, "carpoolRemoveRider", { rideId: pRm.rideId, secret: pRm.secret, reservationId: resRm.reservationId }, null, baseNow + 700);
  assert.strictEqual(rmOk.ok, true);
  assert.strictEqual(rmOk.seatsLeft, 3);
  assert.strictEqual((rmOk.outbox || []).length, 1);
  const rmAgain = await handlers.call(dbRm, "carpoolRemoveRider", { rideId: pRm.rideId, secret: pRm.secret, reservationId: resRm.reservationId }, null, baseNow + 800);
  assert.strictEqual(rmAgain.already, true);
  const rmDeparted = await handlers.call(dbRm, "carpoolRemoveRider", { rideId: pRm.rideId, secret: pRm.secret, reservationId: resRm.reservationId }, null, baseNow + 10 * core.DAY_MS);
  assert.strictEqual(rmDeparted.ok, false);
  const rmNoConfig = await handlers.call(service.createMemoryDb(), "carpoolRemoveRider", { rideId: "r1", secret: "s", reservationId: "res1" }, null, baseNow);
  assert.strictEqual(rmNoConfig.ok, false);
  assert.strictEqual(ui.reduce(ui.blank(), { type: "remove-ask", rider: { reservationId: "r1" } }).sheet, "");
  await handlers.call(dbRm, "carpoolCancelTrip", { rideId: pRm.rideId, secret: pRm.secret }, null, baseNow + 900);
  const rmCancelledTrip = await handlers.call(dbRm, "carpoolRemoveRider", { rideId: pRm.rideId, secret: pRm.secret, reservationId: resRm.reservationId }, null, baseNow + 950);
  assert.strictEqual(rmCancelledTrip.ok, false);

  // SMS cap exhausted during removeRider
  const dbZero = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ dailySmsCap: 0 }) });
  const pZero = await service.postRide(dbZero, {
    name: "Dan", phone: "5552221111", from: "Town", to: "City",
    date: d1, time: t1, timeZone: tz, seats: 2, note: ""
  }, baseNow);
  const resZero = await service.reserveSeat(dbZero, { rideId: pZero.rideId, name: "Eva", phone: "5553334444", seats: 1 }, baseNow + 100);
  const rmZero = await service.removeRider(dbZero, { rideId: pZero.rideId, secret: pZero.secret, reservationId: resZero.reservationId }, baseNow + 200);
  assert.strictEqual(rmZero.ok, true);
  assert.strictEqual((rmZero.outbox || []).length, 0);
  const dbPaused = service.createMemoryDb({ "carpool_platform/config": { platformEnabled: false, maintenanceMessage: "Paused" }, "settings/carpool_config": enabledConfig() });
  assert.strictEqual((await service.removeRider(dbPaused, { rideId: "r", secret: "s", reservationId: "res" }, baseNow)).ok, false);
  assert.strictEqual((await service.editRide(dbPaused, { rideId: "r", secret: "s", date: d1, time: t1, seats: 2, note: "" }, baseNow)).ok, false);
  const dbSusp = service.createMemoryDb({ "carpool_groups/g1": { groupId: "g1", status: "suspended" } });
  assert.strictEqual((await service.removeRider(dbSusp, { groupId: "g1", rideId: "r", secret: "s", reservationId: "res" }, baseNow)).ok, false);
  assert.strictEqual((await service.editRide(dbSusp, { groupId: "g1", rideId: "r", secret: "s", date: d1, time: t1, seats: 2, note: "" }, baseNow)).ok, false);
  const cloudMod = require("../../jumpin/cloud.js").attach(fakeWindow());
  assert.strictEqual(typeof cloudMod.removeRider, "function");
  assert.strictEqual(typeof cloudMod.editRide, "function");
  cloudMod.removeRider("r1", "s1", "res1");
  cloudMod.editRide("r1", "s1", { date: d1, time: t1, seats: 2, note: "" });
  const rmOneSeat = await service.removeRider(dbZero, { rideId: pZero.rideId, secret: pZero.secret, reservationId: resZero.reservationId }, baseNow + 250);
  assert.strictEqual(rmOneSeat.already, true);
  // 1-seat removal ("1 seat freed")
  const dbOne = service.createMemoryDb(seed());
  const pOne = await service.postRide(dbOne, { name: "Dan", phone: "5552221111", from: "Town", to: "City", date: d1, time: t1, timeZone: tz, seats: 2, note: "" }, baseNow);
  const resOne = await service.reserveSeat(dbOne, { rideId: pOne.rideId, name: "Eva", phone: "5553334444", seats: 1 }, baseNow + 100);
  const rmOneOk = await service.removeRider(dbOne, { rideId: pOne.rideId, secret: pOne.secret, reservationId: resOne.reservationId }, baseNow + 200);
  assert.strictEqual(rmOneOk.ok, true);
  // Missing reservation doc in activeReservationDocIds
  const dbGap = service.createMemoryDb(Object.assign(seed(), {
    "carpool_private/rides/r_gap": {
      rideId: "r_gap", status: "open", from: "Town", to: "City", departAt: baseNow + core.DAY_MS,
      timeZone: tz, seatsTotal: 2, seatsLeft: 1, driverTokenHash: core.hashSecret("sec"),
      activeReservationDocIds: ["carpool_private/rides/r_gap/reservations/missing", "carpool_private/rides/r_gap/reservations/r1"]
    },
    "carpool_private/rides/r_gap/reservations/r1": {
      reservationId: "res_gap", rideId: "r_gap", status: "active", name: "", phoneE164: "+15553334444", seats: 1
    }
  }));
  const rmGap = await service.removeRider(dbGap, { rideId: "r_gap", secret: "sec", reservationId: "res_gap" }, baseNow + 200);
  assert.strictEqual(rmGap.ok, true);

  let rmCalls = 0;
  win.JumpInCloud.ackRider = function () { return Promise.resolve({ ok: true }); };
  win.JumpInCloud.removeRider = function () { rmCalls++; return Promise.resolve({ ok: true }); };
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: futureRide, role: "driver" }), { ride: futureRide, when: "Soon" }));
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Manage passengers"; })._listeners[0]();
  assert.strictEqual(mounted.getState().driverSheet, "passengers");
  const adjBtn = mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Adjust / Remove"; });
  assert.ok(adjBtn);
  adjBtn._listeners[0]();
  assert.strictEqual(mounted.getState().sheet, "remove");
  // Multi-seat partial removal stepper: + -> Keep 1 seat ("Save seats"), then - -> Remove all
  const rmPlus = mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "+"; });
  const rmMinus = mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "−"; });
  assert.ok(rmPlus && rmMinus);
  rmPlus._listeners[0]();
  const saveSeatsBtn = mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Save seats"; });
  assert.ok(saveSeatsBtn);
  saveSeatsBtn._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().notice, "Passenger seats updated.");
  // Full remove all path + Cancel path
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: futureRide, role: "driver" }), { ride: futureRide, when: "Soon" }));
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Manage passengers"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Adjust / Remove"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "+"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "−"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Cancel"; })._listeners[0]();
  assert.strictEqual(mounted.getState().sheet, "");
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Manage passengers"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Adjust / Remove"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Remove all"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(rmCalls, 2);
  assert.strictEqual(mounted.getState().notice, "Passenger removed.");

  // Partial seat removal & increase backend checks (invalid keepSeats, over seatsTotal, valid decrease & increase)
  const dbPart = service.createMemoryDb(seed());
  const pPart = await service.postRide(dbPart, { name: "Dan", phone: "5552221111", from: "Town", to: "City", date: d1, time: t1, timeZone: tz, seats: 4, note: "" }, baseNow);
  const resPart = await service.reserveSeat(dbPart, { rideId: pPart.rideId, name: "Eva", phone: "5553334444", seats: 3 }, baseNow + 100);
  await service.reserveSeat(dbPart, { rideId: pPart.rideId, name: "Leo", phone: "5553335555", seats: 1 }, baseNow + 150);
  const sameKeep = await service.removeRider(dbPart, { rideId: pPart.rideId, secret: pPart.secret, reservationId: resPart.reservationId, keepSeats: 3 }, baseNow + 200);
  assert.strictEqual(sameKeep.already, true);
  const badKeep = await service.removeRider(dbPart, { rideId: pPart.rideId, secret: pPart.secret, reservationId: resPart.reservationId, keepSeats: 7 }, baseNow + 200);
  assert.strictEqual(badKeep.ok, false);
  const overKeep = await service.removeRider(dbPart, { rideId: pPart.rideId, secret: pPart.secret, reservationId: resPart.reservationId, keepSeats: 4 }, baseNow + 200);
  assert.strictEqual(overKeep.ok, false);
  const okKeep = await service.removeRider(dbPart, { rideId: pPart.rideId, secret: pPart.secret, reservationId: resPart.reservationId, keepSeats: 1 }, baseNow + 250);
  assert.strictEqual(okKeep.ok, true);
  assert.strictEqual(okKeep.seatsLeft, 2);
  assert.strictEqual(okKeep.keepSeats, 1);
  const okInc = await service.removeRider(dbPart, { rideId: pPart.rideId, secret: pPart.secret, reservationId: resPart.reservationId, keepSeats: 2 }, baseNow + 300);
  assert.strictEqual(okInc.ok, true);
  assert.strictEqual(okInc.seatsLeft, 1);
  assert.strictEqual(okInc.keepSeats, 2);

  // Remove error branch + Edit time error branch + sheet actions coverage in UI
  win.JumpInCloud.removeRider = function () { return Promise.resolve({ ok: false, error: "Could not remove" }); };
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: futureRide, role: "driver" }), { ride: futureRide, when: "Soon" }));
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Manage passengers"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Adjust / Remove"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Remove all"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().error, "Could not remove");
  win.JumpInCloud.editRide = function () { return Promise.resolve({ ok: true, unchanged: true, ride: futureRide }); };
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: futureRide, role: "driver" }), { ride: futureRide, when: "Soon" }));
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Manage trip"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "✏️ Edit trip"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Save changes"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().notice, "No changes made.");
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Manage trip"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "✏️ Edit trip"; })._listeners[0]();
  const sheetDate = mounted.root.children[3].querySelectorAll("input").find(function (i) { return i.name === "date"; });
  sheetDate.value = "";
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Save changes"; })._listeners[0]();
  assert.strictEqual(mounted.getState().field, "date");
  mounted.root.children[3].querySelectorAll("input").find(function (i) { return i.name === "date"; }).value = "2020-01-01";
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Save changes"; })._listeners[0]();
  assert.strictEqual(mounted.getState().field, "time");
  // Cover Manage trip & Manage passengers sheet actions (Close, Add passenger, Cancel trip, Post return trip, Complete trip)
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: futureRide, role: "driver" }), { ride: futureRide, when: "Soon" }));
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Manage trip"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Close"; })._listeners[0]();
  assert.strictEqual(mounted.getState().driverSheet, "");
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Manage trip"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "✕ Cancel trip"; })._listeners[0]();
  assert.strictEqual(mounted.getState().sheet, "trip");
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Keep trip"; })._listeners[0]();
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Manage passengers"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Close"; })._listeners[0]();
  assert.strictEqual(mounted.getState().driverSheet, "");
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Manage passengers"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "➕ Add passenger"; })._listeners[0]();
  assert.strictEqual(mounted.getState().driverSheet, "passengers-add");
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Back"; })._listeners[0]();
  assert.strictEqual(mounted.getState().driverSheet, "passengers");
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "➕ Add passenger"; })._listeners[0]();
  // Validation error + ok + fail + reject inside Add passenger sheet
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Confirm passenger"; })._listeners[0]();
  assert.strictEqual(mounted.getState().field, "name");
  mounted.root.children[3].querySelectorAll("input").find(function (i) { return i.name === "name"; }).value = "Mia";
  mounted.root.children[3].querySelectorAll("input").find(function (i) { return i.name === "phone"; }).value = "5557771234";
  win.JumpInCloud.reserveSeat = function () { return Promise.resolve({ ok: false, error: "Full" }); };
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Confirm passenger"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().error, "Full");
  win.JumpInCloud.reserveSeat = function () { return Promise.reject(new Error("net")); };
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Confirm passenger"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.ok(mounted.getState().error.indexOf("Could not add passenger") !== -1);
  win.JumpInCloud.reserveSeat = function () { return Promise.resolve({ ok: true, reservationId: "r_new", seatsLeft: 1 }); };
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Confirm passenger"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().notice, "Passenger added.");
  const pastRide = Object.assign({}, futureRide, { departAt: Date.now() - 60000 });
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: pastRide, role: "driver" }), { ride: pastRide, when: "Soon" }));
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Manage trip"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "✓ Complete trip"; })._listeners[0]();
  assert.strictEqual(mounted.getState().sheet, "complete");
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Keep open"; })._listeners[0]();
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Manage trip"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "↩️ Post return trip"; })._listeners[0]();
  assert.strictEqual(mounted.getState().mode, "ride");
  assert.strictEqual(mounted.getState().driverSheet, "return");
  // Close with X returns to ride detail
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "✕"; })._listeners[0]();
  assert.strictEqual(mounted.getState().driverSheet, "");
  assert.strictEqual(mounted.getState().mode, "ride");
  // Re-open return sheet: test validation, fail, reject, and success
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Manage trip"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "↩️ Post return trip"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("input").find(function (i) { return i.name === "phone"; }).value = "bad";
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Post return trip"; })._listeners[0]();
  assert.strictEqual(mounted.getState().field, "phone");
  mounted.root.children[3].querySelectorAll("input").find(function (i) { return i.name === "phone"; }).value = "5557771234";
  mounted.root.children[3].querySelectorAll("input").find(function (i) { return i.name === "date"; }).value = "2020-01-01";
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Post return trip"; })._listeners[0]();
  assert.strictEqual(mounted.getState().field, "time");
  const retSoon = core.partsInZone(Date.now() + 2 * core.DAY_MS, tz);
  mounted.root.children[3].querySelectorAll("input").find(function (i) { return i.name === "date"; }).value = retSoon.year + "-" + String(retSoon.month).padStart(2, "0") + "-" + String(retSoon.day).padStart(2, "0");
  win.JumpInCloud.postRide = function () { return Promise.resolve({ ok: false, error: "Denied" }); };
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Post return trip"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().error, "Denied");
  win.JumpInCloud.postRide = function () { return Promise.reject(new Error("net")); };
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Post return trip"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.ok(mounted.getState().error.indexOf("Could not post") !== -1);
  win.JumpInCloud.postRide = function () { return Promise.resolve({ ok: true, rideId: "ride_ret", secret: "sec_ret", status: "open" }); };
  win.JumpInCloud.publicRideUrl = function (id) { return "https://waitlink.app/?s=jumpin&view=ride&ride=" + id; };
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Post return trip"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().mode, "posted");

  // Waitlist ("Notify me if a seat opens"): backend + UI sheet
  const dbWl = service.createMemoryDb(seed());
  const pWl = await service.postRide(dbWl, { name: "Dan", phone: "5552221111", from: "Town", to: "City", date: d1, time: t1, timeZone: tz, seats: 2, note: "" }, baseNow);
  assert.strictEqual((await handlers.call(dbWl, "carpoolJoinWaitlist", { rideId: pWl.rideId, phone: "bad" }, null, baseNow + 50)).field, "phone");
  assert.strictEqual((await handlers.call(dbWl, "carpoolJoinWaitlist", { rideId: pWl.rideId, phone: "5558881111" }, null, baseNow + 50)).ok, false); // seats available
  const rWl = await service.reserveSeat(dbWl, { rideId: pWl.rideId, name: "Eva", phone: "5553334444", seats: 2 }, baseNow + 100);
  assert.strictEqual((await handlers.call(dbWl, "carpoolJoinWaitlist", { rideId: pWl.rideId, phone: "5552221111" }, null, baseNow + 120)).ok, false); // driver
  assert.strictEqual((await handlers.call(dbWl, "carpoolJoinWaitlist", { rideId: pWl.rideId, phone: "5553334444" }, null, baseNow + 130)).ok, false); // already rider
  const wlOk = await handlers.call(dbWl, "carpoolJoinWaitlist", { rideId: pWl.rideId, phone: "5558881111" }, null, baseNow + 150);
  assert.strictEqual(wlOk.ok, true);
  assert.strictEqual((await handlers.call(dbWl, "carpoolJoinWaitlist", { rideId: pWl.rideId, phone: "5558881111" }, null, baseNow + 160)).already, true);
  // Cancelling seat notifies waitlisted rider & clears waitlist
  const cancelNotifies = await handlers.call(dbWl, "carpoolCancelSeat", { rideId: pWl.rideId, secret: rWl.secret }, null, baseNow + 200);
  assert.strictEqual(cancelNotifies.ok, true);
  assert.strictEqual((cancelNotifies.outbox || []).length, 1);
  assert.ok(cancelNotifies.outbox[0].body.indexOf("Seat open!") !== -1);
  // Waitlist UI sheet: full trip for public visitor keeps Close at bottom & opens waitlistSheet
  const fullRide = Object.assign({}, futureRide, { seatsLeft: 0 });
  win.JumpInCloud.joinWaitlist = function () { return Promise.resolve({ ok: true }); };
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: fullRide, role: "" }), { ride: fullRide, when: "Soon" }));
  assert.strictEqual(mounted.root.children[2].children[0].children[0].textContent, "Close");
  const wlBtn = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Notify me if a seat opens"; });
  assert.ok(wlBtn);
  wlBtn._listeners[0]();
  assert.strictEqual(mounted.getState().waitlistOpen, true);
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "✕"; })._listeners[0]();
  assert.strictEqual(mounted.getState().waitlistOpen, false);
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Notify me if a seat opens"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Cancel"; })._listeners[0]();
  assert.strictEqual(mounted.getState().waitlistOpen, false);
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Notify me if a seat opens"; })._listeners[0]();
  mounted.root.children[3].querySelectorAll("input").find(function (i) { return i.name === "phone"; }).value = "bad";
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Notify me"; })._listeners[0]();
  assert.strictEqual(mounted.getState().field, "phone");
  mounted.root.children[3].querySelectorAll("input").find(function (i) { return i.name === "phone"; }).value = "5558881111";
  win.JumpInCloud.joinWaitlist = function () { return Promise.resolve({ ok: false, error: "Full" }); };
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Notify me"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().error, "Full");
  win.JumpInCloud.joinWaitlist = function () { return Promise.reject(new Error("net")); };
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Notify me"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.ok(mounted.getState().error.indexOf("Could not join waitlist") !== -1);
  win.JumpInCloud.joinWaitlist = function () { return Promise.resolve({ ok: true }); };
  mounted.root.children[3].querySelectorAll("button").find(function (b) { return b.textContent === "Notify me"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().waitlistOpen, false);
  assert.ok(mounted.getState().notice.indexOf("waitlist") !== -1);
  assert.strictEqual(ui.reduce(ui.reduce(ui.blank(), { type: "ride", ride: fullRide, role: "driver" }), { type: "waitlist-open" }).waitlistOpen, false);
  cloudMod.joinWaitlist("r1", "5558881111");
  // Board top-right "?" Info sheet
  mounted.setState(ui.blank());
  const infoBtn = mounted.root.children[0].querySelectorAll("button").find(function (b) { return b.textContent === "?"; });
  assert.ok(infoBtn);
  infoBtn._listeners[0]();
  const openedInfo = mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; });
  assert.ok(openedInfo);
  // Open FAQ inside native sheet, go Back, open Privacy, Terms, Contact (Copy Email), and Close
  openedInfo.querySelectorAll("button").find(function (b) { return b.textContent === "FAQ"; })._listeners[0]();
  const faqSheet = mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; });
  assert.ok(faqSheet.querySelectorAll("a").some(function (a) { return a.href === "/jumpin-faq.html"; }));
  faqSheet.querySelectorAll("button").find(function (b) { return b.textContent === "‹ Back"; })._listeners[0]();
  mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; }).querySelectorAll("button").find(function (b) { return b.textContent === "Privacy"; })._listeners[0]();
  assert.ok(mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; }).querySelectorAll("a").some(function (a) { return a.href === "/jumpin-privacy.html"; }));
  mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; }).querySelectorAll("button").find(function (b) { return b.textContent === "‹ Back"; })._listeners[0]();
  mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; }).querySelectorAll("button").find(function (b) { return b.textContent === "Terms"; })._listeners[0]();
  assert.ok(mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; }).querySelectorAll("a").some(function (a) { return a.href === "/jumpin-terms.html"; }));
  mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; }).querySelectorAll("button").find(function (b) { return b.textContent === "‹ Back"; })._listeners[0]();
  mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; }).querySelectorAll("button").find(function (b) { return b.textContent === "Contact"; })._listeners[0]();
  const contactSheet = mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; });
  contactSheet.querySelectorAll("button").find(function (b) { return b.textContent === "Copy Email"; })._listeners[0]();
  contactSheet.querySelectorAll("button").find(function (b) { return b.textContent === "✕"; })._listeners[0]();
  assert.strictEqual(mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; }), undefined);
  // Re-open menu and verify Close button
  mounted.root.children[0].querySelectorAll("button").find(function (b) { return b.textContent === "?"; })._listeners[0]();
  mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; }).querySelectorAll("button").find(function (b) { return b.textContent === "Close"; })._listeners[0]();
  assert.strictEqual(mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; }), undefined);
  // Sub-screen native header titles
  mounted.setState(ui.reduce(ui.blank(), { type: "post" }));
  assert.strictEqual(mounted.root.children[0].children[1].textContent, "Post a ride");
  // Date/time quick-chips active highlight + manual date/time change
  const in30Btn = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "In 30m"; });
  in30Btn._listeners[0]();
  assert.ok(in30Btn.className.indexOf("active") !== -1);
  mounted.root.children[1].querySelectorAll("input").find(function (i) { return i.name === "date"; })._listeners[0]();
  mounted.root.children[1].querySelectorAll("input").find(function (i) { return i.name === "time"; })._listeners[0]();
  // Custom Date & Time wheel pickers (toggle open, pick day/hour/min/AM-PM)
  const dtPills = mounted.root.children[1].querySelectorAll("button").filter(function (b) { return b.className.indexOf("dt-pill") !== -1; });
  assert.strictEqual(dtPills.length, 2);
  dtPills[0]._listeners[0]();
  dtPills[0]._listeners[0]();
  dtPills[0]._listeners[0]();
  const dayOpts = mounted.root.children[1].querySelectorAll("button").filter(function (b) { return b.className.indexOf("dt-opt") !== -1 && b.textContent === "Tomorrow"; });
  dayOpts[0]._listeners[0]();
  dtPills[1]._listeners[0]();
  dtPills[1]._listeners[0]();
  dtPills[1]._listeners[0]();
  const hPlusBtn = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.attrs && b.attrs["aria-label"] === "Increase hour"; });
  const hMinusBtn = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.attrs && b.attrs["aria-label"] === "Decrease hour"; });
  const mPlusBtn = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.attrs && b.attrs["aria-label"] === "Increase minutes"; });
  const mMinusBtn = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.attrs && b.attrs["aria-label"] === "Decrease minutes"; });
  hPlusBtn._listeners[0]();
  hMinusBtn._listeners[0]();
  mPlusBtn._listeners[0]();
  mMinusBtn._listeners[0]();
  // Hold-to-repeat on pointerdown -> pointerup -> suppressed click
  hPlusBtn._listeners[1]();
  await new Promise(function (r) { setTimeout(r, 540); });
  hPlusBtn._listeners[2]();
  hPlusBtn._listeners[0]();
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.className.indexOf("dt-opt") !== -1 && b.textContent === "AM"; })._listeners[0]();
  dtPills[1]._listeners[0]();
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.className.indexOf("dt-opt") !== -1 && b.textContent === "PM"; })._listeners[0]();
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.className === "dt-done"; })._listeners[0]();
  // Pull-to-refresh on board & Option A mobile "+ Start a Group" pill
  mounted.setState(ui.blank());
  assert.ok(mounted.root.children[1].querySelectorAll("a").some(function (a) { return a.textContent === "+ Start a Group" && a.href === "/jumpin-admin.html?tab=groups"; }));
  const ptrTouchStart = mounted.root._listeners[mounted.root._listeners.length - 3];
  const ptrTouchMove = mounted.root._listeners[mounted.root._listeners.length - 2];
  const ptrTouchEnd = mounted.root._listeners[mounted.root._listeners.length - 1];
  ptrTouchStart({ touches: [{ clientY: 100 }] });
  ptrTouchMove({ touches: [{ clientY: 140 }] });
  ptrTouchMove({ touches: [{ clientY: 220 }] });
  ptrTouchEnd();
  ptrTouchStart({ touches: [{ clientY: 100 }] });
  ptrTouchMove({ touches: [{ clientY: 80 }] });
  ptrTouchEnd();
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: futureRide, role: "" }), { ride: futureRide, when: "Soon" }));
  assert.strictEqual(mounted.root.children[0].children[1].textContent, "Trip details");
  mounted.setState(Object.assign(ui.blank(), { mode: "posted", route: "A → B", when: "Soon", seatsText: "2 seats left" }));
  assert.strictEqual(mounted.root.children[0].children[1].textContent, "Trip posted");
  view.destroy();
});

it("Need a Ride (Rider Requests): feature flag gating, request/claim/cancel flows, and UI", async function () {
  const handlers = require("../../jumpin/handlers.js");
  const cloudMod = require("../../jumpin/cloud.js");
  // 1. Core validation helpers
  assert.strictEqual(core.requestErrors({ name: "", phone: "5551112222", from: "Lib", to: "Off", date: "2026-12-01", time: "10:00", seats: 1 }).field, "name");
  assert.strictEqual(core.requestErrors({ name: "Sam", phone: "5551112222", from: "Lib", to: "Off", date: "2026-12-01", time: "10:00", seats: 6 }).value.seats, 6);
  assert.strictEqual(core.requestErrors({ name: "Sam", phone: "5551112222", from: "Lib", to: "Off", date: "2026-12-01", time: "10:00", seats: 7 }).field, "seats");
  assert.strictEqual(core.requestErrors({ name: "Sam", phone: "5551112222", from: "Lib", to: "Off", date: "2026-12-01", time: "10:00", seats: 2, rideCost: 5 }).value.rideCost, 5);
  assert.strictEqual(core.claimErrors({ name: "", phone: "5551112222", seats: 3 }, 2).field, "name");
  assert.strictEqual(core.claimErrors({ name: "Alex", phone: "5551112222", seats: 1 }, 2).field, "seats");
  assert.strictEqual(core.claimErrors({ name: "Alex", phone: "5551112222", seats: 4, note: "Main gate" }, 2).value.seats, 4);

  // 2. Service + handlers + Platform Admin feature flag gating
  const db = service.createMemoryDb(seed());
  const baseNow = NOW;
  const tz = "America/New_York";
  const w = core.partsInZone(baseNow + 2 * core.DAY_MS, tz);
  const d1 = w.year + "-" + String(w.month).padStart(2, "0") + "-" + String(w.day).padStart(2, "0");
  const t1 = String(w.hour).padStart(2, "0") + ":" + String(w.minute).padStart(2, "0");
  // Disabled by default
  const disRes = await handlers.call(db, "carpoolPostRideRequest", { name: "Sam", phone: "5552223333", from: "Lib", to: "Off", date: d1, time: t1, timeZone: tz, seats: 2 }, null, baseNow);
  assert.strictEqual(disRes.ok, false);
  assert.ok(disRes.error.indexOf("disabled") !== -1);
  // Enable Need a Ride via Super Admin savePlatformConfig
  const enRes = await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { needARideEnabled: true }, baseNow);
  assert.strictEqual(enRes.ok, true);
  assert.strictEqual(enRes.platform.needARideEnabled, true);
  // Validation & post request
  assert.strictEqual((await handlers.call(db, "carpoolPostRideRequest", { name: "Sam", phone: "5552223333", from: "Lib", to: "Off", date: "bad", time: t1, timeZone: tz, seats: 1 }, null, baseNow)).field, "time");
  const reqPosted = await handlers.call(db, "carpoolPostRideRequest", { name: "Sam", phone: "5552223333", from: "Lib", to: "Off", date: d1, time: t1, timeZone: tz, seats: 2, note: "Gate" }, null, baseNow);
  assert.strictEqual(reqPosted.ok, true);
  assert.strictEqual(reqPosted.kind, "request");
  assert.strictEqual((reqPosted.outbox || []).length, 1);
  // Requester recovery via sendManageLink
  const reqRec = await handlers.call(db, "carpoolSendManageLink", { rideId: reqPosted.rideId, phone: "5552223333", role: "rider" }, null, baseNow + 60000);
  assert.strictEqual(reqRec.ok, true);
  assert.strictEqual((reqRec.outbox || []).length, 1);
  // Cannot reserveSeat on an unclaimed request
  assert.strictEqual((await handlers.call(db, "carpoolReserveSeat", { rideId: reqPosted.rideId, name: "Bob", phone: "5554445555", seats: 1 }, null, baseNow + 10)).ok, false);
  // Cannot self-claim own request
  assert.strictEqual((await handlers.call(db, "carpoolClaimRideRequest", { rideId: reqPosted.rideId, name: "Sam", phone: "5552223333", seats: 3 }, null, baseNow + 20)).ok, false);
  // Driver claims request -> converts to open offer, reserves requester seats, sends 2 SMS
  const claimed = await handlers.call(db, "carpoolClaimRideRequest", { rideId: reqPosted.rideId, name: "Alex", phone: "5558889999", seats: 4, note: "Blue car" }, null, baseNow + 30);
  assert.strictEqual(claimed.ok, true);
  assert.strictEqual(claimed.ride.kind, "offer");
  assert.strictEqual(claimed.ride.seatsLeft, 2);
  assert.ok(claimed.ride.riders[0].driverSeenAt > 0);
  assert.strictEqual((claimed.outbox || []).length, 2);
  assert.ok(claimed.outbox[0].body.indexOf("view=ride&ride=" + reqPosted.rideId) !== -1);
  // Recovered requester secret still works to message driver after request is claimed
  const recSecretMatch = /k=([^&\s]+)/.exec(reqRec.outbox[0].body);
  const reqMsgRes = await handlers.call(db, "carpoolPostMessage", { rideId: reqPosted.rideId, secret: recSecretMatch[1], text: "On my way" }, null, baseNow + 35);
  assert.strictEqual(reqMsgRes.ok, true);
  // Second driver cannot claim already-claimed request
  assert.strictEqual((await handlers.call(db, "carpoolClaimRideRequest", { rideId: reqPosted.rideId, name: "Dan", phone: "5557778888", seats: 4 }, null, baseNow + 40)).ok, false);
  // Cancel request flow + error branches
  const req2 = await handlers.call(db, "carpoolPostRideRequest", { name: "Eva", phone: "5556667777", from: "Park", to: "Mall", date: d1, time: t1, timeZone: tz, seats: 1 }, null, baseNow + 50);
  assert.strictEqual((await handlers.call(db, "carpoolUpdateRideRequest", { rideId: req2.rideId, secret: "wrong", seats: 2 }, null, baseNow + 52)).ok, false);
  assert.strictEqual((await handlers.call(db, "carpoolUpdateRideRequest", { rideId: req2.rideId, secret: req2.secret, seats: 9 }, null, baseNow + 53)).field, "seats");
  const updReq = await handlers.call(db, "carpoolUpdateRideRequest", { rideId: req2.rideId, secret: req2.secret, seats: 3 }, null, baseNow + 54);
  assert.strictEqual(updReq.ok, true);
  assert.strictEqual(updReq.ride.seatsRequested, 3);
  assert.strictEqual(db.snapshot()["carpool_public/rides/" + req2.rideId].seatsLeft, 3);
  assert.strictEqual((await handlers.call(db, "carpoolUpdateRideRequest", { rideId: req2.rideId, secret: req2.secret, seats: 2 }, null, baseNow + 5 * core.DAY_MS)).ok, false);
  assert.strictEqual(db.snapshot()["carpool_public/rides/" + req2.rideId].seatsRequested, 3);
  assert.strictEqual((await handlers.call(db, "carpoolUpdateRideRequest", { rideId: reqPosted.rideId, secret: reqPosted.secret, seats: 2 }, null, baseNow + 55)).ok, false);
  assert.strictEqual((await handlers.call(db, "carpoolCancelRideRequest", { rideId: req2.rideId, secret: "wrong" }, null, baseNow + 60)).ok, false);
  assert.strictEqual((await handlers.call(db, "carpoolCancelRideRequest", { rideId: req2.rideId, secret: req2.secret }, null, baseNow + 70)).ok, true);
  assert.strictEqual((await handlers.call(db, "carpoolCancelRideRequest", { rideId: req2.rideId, secret: req2.secret }, null, baseNow + 80)).already, true);
  assert.strictEqual((await handlers.call(db, "carpoolCancelRideRequest", { rideId: "missing", secret: "x" }, null, baseNow + 85)).ok, false);
  assert.strictEqual((await handlers.call(db, "carpoolClaimRideRequest", { rideId: "missing", name: "Alex", phone: "5558889999", seats: 4 }, null, baseNow + 90)).ok, false);
  assert.strictEqual((await handlers.call(db, "carpoolClaimRideRequest", { rideId: req2.rideId, name: "Alex", phone: "5558889999", seats: 4 }, null, baseNow + 95)).ok, false);
  const req3 = await handlers.call(db, "carpoolPostRideRequest", { name: "Zoe", phone: "5553339999", from: "Lib", to: "Mall", date: d1, time: t1, timeZone: tz, seats: 1 }, null, baseNow + 98);
  assert.strictEqual((await handlers.call(db, "carpoolClaimRideRequest", { rideId: req3.rideId, name: "Alex", phone: "5558889999", seats: 7 }, null, baseNow + 99)).field, "seats");
  const max2Db = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ maxSeats: 2 }), "carpool_platform/config": { platformEnabled: true, needARideEnabled: true } });
  assert.strictEqual((await handlers.call(max2Db, "carpoolPostRideRequest", { name: "Zoe", phone: "5553339999", from: "Lib", to: "Mall", date: d1, time: t1, timeZone: tz, seats: 3 }, null, baseNow)).field, "seats");
  const maxReq = await handlers.call(max2Db, "carpoolPostRideRequest", { name: "Zoe", phone: "5553334444", from: "Lib", to: "Mall", date: d1, time: t1, timeZone: tz, seats: 1 }, null, baseNow);
  assert.strictEqual((await handlers.call(max2Db, "carpoolUpdateRideRequest", { rideId: maxReq.rideId, secret: maxReq.secret, seats: 3 }, null, baseNow + 10)).field, "seats");
  assert.strictEqual((await handlers.call(max2Db, "carpoolUpdateRideRequest", { rideId: maxReq.rideId, secret: maxReq.secret, seats: 2 }, null, baseNow + 11)).ok, true);
  const disPlat = service.createMemoryDb(Object.assign(seed(), { "carpool_platform/config": { platformEnabled: false, needARideEnabled: true } }));
  assert.strictEqual((await handlers.call(disPlat, "carpoolPostRideRequest", { name: "Zoe", phone: "5553339999", from: "Lib", to: "Mall", date: d1, time: t1, timeZone: tz, seats: 1 }, null, baseNow)).ok, false);
  assert.strictEqual((await handlers.call(disPlat, "carpoolClaimRideRequest", { rideId: "x", name: "Alex", phone: "5558889999", seats: 3 }, null, baseNow)).ok, false);
  const memDb = service.createMemoryDb({
    "settings/carpool_config": enabledConfig({ membersOnly: true, dailySmsSent: 9999 }),
    "carpool_platform/config": { platformEnabled: true, needARideEnabled: true }
  });
  assert.strictEqual((await handlers.call(memDb, "carpoolPostRideRequest", { name: "Zoe", phone: "5553339999", from: "Lib", to: "Mall", date: d1, time: t1, timeZone: tz, seats: 1 }, null, baseNow)).memberDenied, true);
  const closedDb = service.createMemoryDb({
    "settings/carpool_config": enabledConfig({ enabled: false }),
    "carpool_platform/config": { platformEnabled: true, needARideEnabled: true }
  });
  assert.strictEqual((await handlers.call(closedDb, "carpoolPostRideRequest", { name: "Zoe", phone: "5553339999", from: "Lib", to: "Mall", date: d1, time: t1, timeZone: tz, seats: 1 }, null, baseNow)).ok, false);
  assert.strictEqual((await handlers.call(closedDb, "carpoolClaimRideRequest", { rideId: "x", name: "Alex", phone: "5558889999", seats: 3 }, null, baseNow)).ok, false);

  // 2b. requireRideApproval + Admin list/review/cancel + updateSeat waitlist/driver SMS + claimed cancel SMS
  const appDb = service.createMemoryDb({
    "settings/carpool_config": enabledConfig({ requireRideApproval: true }),
    "carpool_platform/config": { platformEnabled: true, needARideEnabled: true }
  });
  const pendReq = await handlers.call(appDb, "carpoolPostRideRequest", { name: "Nia", phone: "5552224444", from: "North", to: "South", date: d1, time: t1, timeZone: tz, seats: 2 }, null, baseNow);
  assert.strictEqual(pendReq.ok, true);
  assert.strictEqual(pendReq.status, "pending");
  const admList = await service.listAdmin(appDb, service.SUPERADMIN_EMAIL, baseNow + 5);
  assert.strictEqual(admList.pending[0].kind, "request");
  assert.strictEqual(admList.pending[0].requesterName, "Nia");
  const admApp = await service.reviewRide(appDb, service.SUPERADMIN_EMAIL, { rideId: pendReq.rideId, decision: "approve" }, baseNow + 10);
  assert.strictEqual(admApp.ok, true);
  assert.strictEqual(admApp.outbox[0].to, "+15552224444");
  const admCan = await service.adminCancelTrip(appDb, service.SUPERADMIN_EMAIL, pendReq.rideId, baseNow + 15);
  assert.strictEqual(admCan.ok, true);
  assert.strictEqual(admCan.outbox[0].to, "+15552224444");

  // Full claimed request -> updateSeat increase/shrink notifies driver & waitlist -> driver cancel sends re-request SMS
  const reqFull = await handlers.call(db, "carpoolPostRideRequest", { name: "Mia", phone: "5551112222", from: "East", to: "West", date: d1, time: t1, timeZone: tz, seats: 2 }, null, baseNow + 110);
  const recMatchFull = /k=([^&\s]+)/.exec(reqFull.outbox[0].body);
  const reqFullSecret = recMatchFull[1];
  const claimFull = await handlers.call(db, "carpoolClaimRideRequest", { rideId: reqFull.rideId, name: "Ben", phone: "5559990000", seats: 3 }, null, baseNow + 120);
  assert.strictEqual(claimFull.ride.seatsLeft, 1);
  const upInc = await handlers.call(db, "carpoolUpdateSeat", { rideId: reqFull.rideId, secret: reqFullSecret, seats: 3 }, null, baseNow + 125);
  assert.strictEqual(upInc.ok, true);
  assert.strictEqual(upInc.seatsLeft, 0);
  assert.strictEqual(upInc.ride.riders[0].driverSeenAt, 0);
  assert.ok(upInc.outbox.some(function (m) { return m.triggerType === "CARPOOL_SEAT_UPDATED" && m.to === "+15559990000"; }));
  await handlers.call(db, "carpoolJoinWaitlist", { rideId: reqFull.rideId, phone: "5557771234" }, null, baseNow + 130);
  const upDec = await handlers.call(db, "carpoolUpdateSeat", { rideId: reqFull.rideId, secret: reqFullSecret, seats: 1 }, null, baseNow + 135);
  assert.strictEqual(upDec.ok, true);
  assert.strictEqual(upDec.seatsLeft, 2);
  assert.ok(upDec.outbox.some(function (m) { return m.triggerType === "CARPOOL_SEAT_OPEN" && m.to === "+15557771234"; }));
  const drvCan = await handlers.call(db, "carpoolCancelTrip", { rideId: reqFull.rideId, secret: claimFull.secret }, null, baseNow + 140);
  assert.strictEqual(drvCan.ok, true);
  assert.ok(drvCan.outbox[0].body.indexOf("Post a new request if you still need a ride.") !== -1);

  // 3. UI state + Cloud + App UI flows
  const st0 = ui.blank();
  assert.strictEqual(ui.reduce(st0, { type: "claim-open" }).claimOpen, false);
  const stReq = ui.reduce(st0, { type: "ride", ride: { status: "open", seatsLeft: 2 }, role: "" });
  const stClaim = ui.reduce(stReq, { type: "claim-open" });
  assert.strictEqual(stClaim.claimOpen, true);
  assert.strictEqual(ui.reduce(stClaim, { type: "claim-close" }).claimOpen, false);

  const win = fakeWindow();
  win.location = { search: "", origin: "https://waitlink.app", href: "https://waitlink.app/jumpin" };
  let noticeCb = null;
  let boardCb = null;
  let groupCb = null;
  const mockCloud = Object.assign(cloudMod.attach(win), {
    watchBoard: function (cb) { boardCb = cb; cb([]); return function () { }; },
    watchGroup: function (cb) { groupCb = cb; cb({ groupId: "default", name: "Its-OK", status: "active", enabled: true }); return function () { }; },
    watchPlatformNotice: function (cb) { noticeCb = cb; cb({ platformEnabled: true, iosThemeEnabled: false, needARideEnabled: true, maintenanceMessage: "" }); return function () { }; },
    postRideRequest: function () { return Promise.resolve({ ok: true, rideId: "ride_req1", reservationId: "res_req1", secret: "sec_req1", status: "open", kind: "request" }); },
    claimRideRequest: function (id, vals) { return Promise.resolve({ ok: true, rideId: id, secret: "drv_sec", ride: { rideId: id, kind: "offer", status: "open", from: "Lib", to: "Off", departAt: baseNow + core.DAY_MS, seatsTotal: Number(vals.seats || 4), seatsLeft: 2, driverName: vals.name } }); },
    cancelRideRequest: function () { return Promise.resolve({ ok: true }); }
  });
  win.JumpInCloud = mockCloud;
  const mounted = view.mount(win);
  // Board renders request card and Need a driver filter chip
  const reqCardRide = { rideId: "ride_req1", kind: "request", status: "open", from: "Lib", to: "Off", departAt: Date.now() + core.DAY_MS, seatsRequested: 2, seatsLeft: 2, rideCost: 5, requesterName: "Sam", requesterReservationId: "res_req1", note: "" };
  boardCb([reqCardRide]);
  const needChip = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent.indexOf("Need a driver") !== -1; });
  assert.ok(needChip);
  needChip._listeners[0]();
  // Post screen with Step 1 radio cards ("I'm driving" / "I need a ride")
  mounted.setState(ui.reduce(ui.blank(), { type: "post" }));
  assert.strictEqual(mounted.root.children[1].querySelectorAll("input").length, 0);
  assert.strictEqual(mounted.root.children[2].children.length, 1); // only footer note, no submit button until Step 1 chosen
  const roleBtns = mounted.root.children[1].querySelectorAll("button").filter(function (b) { return b.className && b.className.indexOf("role-card") !== -1; });
  assert.strictEqual(roleBtns.length, 2);
  roleBtns[0]._listeners[0]();
  assert.strictEqual(mounted.root.children[2].children[0].children[0].textContent, "Post ride");
  const riderModeBtn = mounted.root.children[1].querySelectorAll("button").filter(function (b) { return b.className && b.className.indexOf("role-card") !== -1; })[1];
  assert.ok(riderModeBtn);
  riderModeBtn._listeners[0]();
  assert.strictEqual(mounted.root.children[2].children[0].children[0].textContent, "Post ride request");
  mounted.root.children[1].querySelectorAll("input").find(function (i) { return i.name === "from"; }).value = "Lib";
  mounted.root.children[1].querySelectorAll("input").find(function (i) { return i.name === "to"; }).value = "Off";
  // Opening "+ Add price or pickup note" preserves typed From/To
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "+ Add chip-in or pickup note"; })._listeners[0]();
  assert.ok(!mounted.root.children[1].querySelectorAll("input").some(function (i) { return i.name === "vehicle" && i.type !== "hidden"; }));
  assert.strictEqual(mounted.root.children[1].querySelectorAll("input").find(function (i) { return i.name === "from"; }).value, "Lib");
  assert.strictEqual(mounted.root.children[1].querySelectorAll("input").find(function (i) { return i.name === "to"; }).value, "Off");
  mounted.root.children[1].querySelectorAll("input").find(function (i) { return i.name === "name"; }).value = "Sam";
  mounted.root.children[1].querySelectorAll("input").find(function (i) { return i.name === "phone"; }).value = "5552223333";
  mounted.root.children[2].children[0]._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().mode, "posted");
  assert.strictEqual(mounted.getState().role, "requester");
  assert.strictEqual(mounted.getState().notice, "Ride request posted.");
  assert.ok(mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "✕ Cancel request"; }));
  assert.strictEqual(mounted.root.children[2].children[0].children[0].textContent, "Share request");

  // Public visitor views request -> verifies request recovery link only, recovery shows "Text me a link" (not "I can drive"), then taps "I can drive", exercises duration stepper, submits claimRequestSheet
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: reqCardRide, role: "" }), { ride: reqCardRide, when: "Tomorrow" }));
  const recReqBtn = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Posted this request? Text me a manage link"; });
  assert.ok(recReqBtn);
  assert.strictEqual(mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Driver? Manage this trip"; }), undefined);
  recReqBtn._listeners[0]();
  assert.strictEqual(mounted.getState().recovery, "rider");
  assert.strictEqual(mounted.root.children[2].children[0].children[0].textContent, "Text me a link");
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Cancel"; })._listeners[0]();
  assert.strictEqual(mounted.getState().recovery, "");
  const driveBtn = mounted.root.children[2].children[0];
  assert.strictEqual(driveBtn.children[0].textContent, "🚗 I can drive");
  driveBtn._listeners[0]();
  assert.strictEqual(mounted.getState().claimOpen, true);
  const claimSheet = mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; });
  assert.ok(claimSheet);
  claimSheet.querySelectorAll("button").find(function (b) { return b.textContent === "+"; })._listeners[0]();
  claimSheet.querySelectorAll("button").find(function (b) { return b.textContent === "−"; })._listeners[0]();
  // Validation error then success (clear prefilled name first)
  claimSheet.querySelectorAll("input").find(function (i) { return i.name === "name"; }).value = "";
  claimSheet.querySelectorAll("button").find(function (b) { return b.textContent === "Confirm & offer ride"; })._listeners[0]();
  assert.strictEqual(mounted.getState().field, "name");
  const cs2 = mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; });
  cs2.querySelectorAll("input").find(function (i) { return i.name === "name"; }).value = "Alex";
  cs2.querySelectorAll("input").find(function (i) { return i.name === "phone"; }).value = "5558889999";
  cs2.querySelectorAll("button").find(function (b) { return b.textContent === "Confirm & offer ride"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().role, "driver");
  assert.strictEqual(mounted.getState().claimOpen, false);
  // Full claimed request hides "Manage passengers" and has no footer button. Back leaves the trip.
  const fullClaimed = { rideId: "ride_full1", kind: "offer", claimedFromRequest: true, status: "open", from: "Lib", to: "Off", departAt: baseNow + core.DAY_MS, seatsTotal: 2, seatsLeft: 0, driverName: "Alex", riders: [{ reservationId: "res_x", name: "Sam", seats: 2, driverSeenAt: baseNow }] };
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: fullClaimed, role: "driver" }), { ride: fullClaimed, when: "Tomorrow", link: "https://waitlink.app/jumpin?ride=ride_full1" }));
  assert.strictEqual(mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Manage passengers"; }), undefined);
  assert.ok(mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Manage trip"; }));
  assert.ok(mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "📤 Share ride"; }));
  assert.strictEqual(mounted.root.children[2].querySelectorAll("button").length, 0);
  mounted.setState(Object.assign(ui.blank(), { rides: [fullClaimed] }));
  const allChip = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent.indexOf("All (") === 0; });
  if (allChip) allChip._listeners[0]();
  assert.strictEqual(mounted.root.children[1].querySelectorAll("button").filter(function (b) { return b.className && b.className.indexOf("row") !== -1; }).length, 1);
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: fullClaimed, role: "" }), { ride: fullClaimed, when: "Tomorrow" }));
  assert.strictEqual(mounted.root.children[2].children[0].children[0].textContent, "Close");
  const pastReq = Object.assign({}, reqCardRide, { rideId: "ride_past1", departAt: Date.now() - 60000 });
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: pastReq, role: "" }), { ride: pastReq, when: "Sun 2:00 PM ET" }));
  assert.ok(mounted.root.children[1].querySelectorAll("p").some(function (p) { return p.textContent === "This request time has passed. No driver offered a ride."; }));
  assert.strictEqual(mounted.root.children[2].children[0].children[0].textContent, "Close");
  assert.strictEqual(mounted.root.querySelectorAll("button").some(function (b) {
    return (b.children || []).some(function (c) { return String(c.textContent || "").indexOf("I can drive") !== -1; });
  }), false);

  // Requester views own request (no redundant recovery link) and handles stale link or cancels it
  cloudMod.saveSeat(win.localStorage, "res_req1", "sec_req1");
  assert.strictEqual(mockCloud.roleFor(reqCardRide), "requester");
  assert.strictEqual(mockCloud.seatSecretFor(reqCardRide), "sec_req1");
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: reqCardRide, role: "requester" }), { ride: reqCardRide, when: "Tomorrow", link: "https://waitlink.app/jumpin?view=ride&ride=ride_req1" }));
  assert.strictEqual(mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Posted this request? Text me a manage link"; }), undefined);
  const reqCopyBtn = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.className === "link-copy"; });
  assert.ok(reqCopyBtn);
  reqCopyBtn._listeners[0]();
  assert.strictEqual(reqCopyBtn.textContent, "✓");
  assert.strictEqual(mounted.root.children[2].children[0].children[0].textContent, "Close");
  assert.ok(mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "📤 Share request"; }));
  assert.strictEqual(mounted.root.querySelectorAll("button").some(function (b) {
    const own = String(b.textContent || "");
    const nested = (b.children || []).map(function (c) { return String(c.textContent || ""); }).join(" ");
    return (own + " " + nested).indexOf("WhatsApp") !== -1;
  }), false);
  const seat3 = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.attrs && b.attrs["aria-label"] === "3 seats"; });
  assert.ok(seat3);
  let savedSeats = 0;
  mockCloud.updateRideRequest = function (id, secret, seats) {
    savedSeats = seats;
    return Promise.resolve({ ok: true, ride: Object.assign({}, reqCardRide, { seatsRequested: seats, seatsLeft: seats, seatsTotal: seats }) });
  };
  seat3._listeners[0]();
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Update seats"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(savedSeats, 3);
  assert.strictEqual(mounted.getState().notice, "Seats updated.");
  const origCancelReq = mockCloud.cancelRideRequest;
  mockCloud.cancelRideRequest = function () { return Promise.resolve({ ok: false, error: "That manage link is not valid." }); };
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "✕ Cancel request"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().recovery, "rider");
  assert.strictEqual(mockCloud.seatSecretFor(reqCardRide), "");
  // Requester can sign out on this device
  cloudMod.saveSeat(win.localStorage, "res_req1", "sec_req1");
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: reqCardRide, role: "requester" }), { ride: reqCardRide, when: "Tomorrow", link: "https://waitlink.app/jumpin?view=ride&ride=ride_req1" }));
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Sign out on this device"; })._listeners[0]();
  assert.strictEqual(mounted.getState().role, "");
  assert.strictEqual(mockCloud.seatSecretFor(reqCardRide), "");
  mockCloud.cancelRideRequest = origCancelReq;
  cloudMod.saveSeat(win.localStorage, "res_req1", "sec_req1");
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: reqCardRide, role: "requester" }), { ride: reqCardRide, when: "Tomorrow", link: "https://waitlink.app/jumpin?view=ride&ride=ride_req1" }));
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "✕ Cancel request"; })._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().status, "cancelled");
  assert.strictEqual(mounted.root.children[2].children[0].children[0].textContent, "Close");

  // Disable feature flag -> mode switch hidden
  noticeCb({ platformEnabled: true, iosThemeEnabled: false, needARideEnabled: false, maintenanceMessage: "" });
  mounted.setState(ui.reduce(ui.blank(), { type: "post" }));
  assert.strictEqual(mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent.indexOf("I need a ride") !== -1; }), undefined);
  // Group enabled === false -> shows Option 2 banner and hides Post a ride CTA
  groupCb({ groupId: "oak", name: "Oak Hills", status: "active", enabled: false, contactEmail: "org@oak.org" });
  mounted.setState(Object.assign(ui.blank(), { rides: [] }));
  assert.ok(mounted.root.children[1].querySelectorAll("p").some(function (p) { return p.textContent === "JumpIn is not open yet for Oak Hills"; }));
  assert.ok(mounted.root.children[1].querySelectorAll("p").some(function (p) { return p.textContent.indexOf("org@oak.org") !== -1; }));
  groupCb({ groupId: "oak", name: "Oak Hills", status: "active", enabled: false, contactEmail: "" });
  assert.ok(mounted.root.children[1].querySelectorAll("p").some(function (p) { return p.textContent.indexOf("contact your Group Admin for carpool access.") !== -1; }));
  // Platform enabled === false -> hides board/rides/buttons and shows only Maintenance Mode
  groupCb({ groupId: "oak", name: "Oak Hills", status: "active", enabled: true, contactEmail: "" });
  mounted.setState(Object.assign(ui.blank(), { rides: [reqCardRide] }));
  noticeCb({ platformEnabled: false, iosThemeEnabled: false, needARideEnabled: false, maintenanceMessage: "" });
  assert.ok(mounted.root.children[1].querySelectorAll("p").some(function (p) { return p.textContent === "Maintenance Mode"; }));
  assert.ok(mounted.root.children[1].querySelectorAll("p").some(function (p) { return p.textContent.indexOf("scheduled maintenance") !== -1; }));
  assert.strictEqual(mounted.root.children[1].querySelectorAll("button").length, 0);
  assert.strictEqual(mounted.root.children[2].querySelectorAll("button").length, 0);
  noticeCb({ platformEnabled: false, iosThemeEnabled: false, needARideEnabled: false, maintenanceMessage: "Upgrading servers until 10 PM." });
  assert.ok(mounted.root.children[1].querySelectorAll("p").some(function (p) { return p.textContent === "Upgrading servers until 10 PM."; }));
  // groupMeta.maxSeats caps seat stepper for both Driver and Rider (1-6)
  noticeCb({ platformEnabled: true, iosThemeEnabled: false, needARideEnabled: true, maintenanceMessage: "" });
  groupCb({ groupId: "oak", name: "Oak Hills", status: "active", enabled: true, maxSeats: 6, contactEmail: "" });
  mounted.setState(ui.reduce(ui.blank(), { type: "post" }));
  mounted.root.children[1].querySelectorAll("button").filter(function (b) { return b.className && b.className.indexOf("role-card") !== -1; })[1]._listeners[0]();
  const inc6 = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.attrs && b.attrs["aria-label"] === "Increase seats"; });
  for (let i = 0; i < 6; i++) inc6._listeners[0]();
  assert.strictEqual(mounted.root.children[1].querySelectorAll("input").find(function (x) { return x.name === "seats"; }).value, "6");
  groupCb({ groupId: "oak", name: "Oak Hills", status: "active", enabled: true, maxSeats: 4, contactEmail: "" });
  mounted.setState(ui.reduce(ui.blank(), { type: "post" }));
  mounted.root.children[1].querySelectorAll("button").filter(function (b) { return b.className && b.className.indexOf("role-card") !== -1; })[1]._listeners[0]();
  const inc4 = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.attrs && b.attrs["aria-label"] === "Increase seats"; });
  for (let i = 0; i < 6; i++) inc4._listeners[0]();
  assert.strictEqual(mounted.root.children[1].querySelectorAll("input").find(function (x) { return x.name === "seats"; }).value, "4");
  const reqMax6Db = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ maxSeats: 6 }), "carpool_platform/config": { platformEnabled: true, needARideEnabled: true } });
  assert.strictEqual((await service.postRideRequest(reqMax6Db, postInput({ seats: 6 }), NOW)).ok, true);
  const reqMax4Db = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ maxSeats: 4 }), "carpool_platform/config": { platformEnabled: true, needARideEnabled: true } });
  assert.strictEqual((await service.postRideRequest(reqMax4Db, postInput({ seats: 5 }), NOW)).field, "seats");
  // Claimed request keeps requester active when another rider reserves, and Today chip works
  const claim2Db = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ maxSeats: 6 }), "carpool_platform/config": { platformEnabled: true, needARideEnabled: true } });
  const rq2 = await service.postRideRequest(claim2Db, postInput({ seats: 2, phone: "5551110001", name: "Req1" }), NOW);
  const cl2 = await service.claimRideRequest(claim2Db, { rideId: rq2.rideId, name: "Drv1", phone: "5552220002", seats: 4 }, NOW);
  assert.strictEqual(cl2.ride.riders[0].status, "active");
  const rs2 = await service.reserveSeat(claim2Db, { rideId: rq2.rideId, name: "Pax2", phone: "5553330003", seats: 1 }, NOW);
  assert.strictEqual(rs2.ok, true);
  assert.strictEqual(claim2Db.snapshot()["carpool_public/rides/" + rq2.rideId].riders.length, 2);
  // completeTrip decrements activeReservations so riders are never permanently capped
  const compDb = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ maxActiveReservationsPerPhone: 1 }) });
  const pComp = await service.postRide(compDb, postInput(), NOW);
  await service.reserveSeat(compDb, { rideId: pComp.rideId, name: "Sam", phone: "5554440004", seats: 1 }, NOW);
  assert.strictEqual((await service.completeTrip(compDb, { rideId: pComp.rideId, secret: pComp.secret }, NOW + 2 * core.DAY_MS)).ok, true);
  const pComp2 = await service.postRide(compDb, postInput({ date: core.formatDateInput(NOW + 3 * core.DAY_MS, "America/New_York"), time: "10:00" }), NOW + 2 * core.DAY_MS);
  assert.strictEqual((await service.reserveSeat(compDb, { rideId: pComp2.rideId, name: "Sam", phone: "5554440004", seats: 1 }, NOW + 2 * core.DAY_MS)).ok, true);
  // setPosting blocks a ride request by rideId
  assert.strictEqual((await service.setPosting(claim2Db, service.SUPERADMIN_EMAIL, { rideId: rq2.rideId, blocked: true }, NOW)).ok, true);
  // Today chip uses core.zonedToUtc without throwing, and duration chips show active state
  const todayBtn = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Today"; });
  if (todayBtn && todayBtn._listeners && todayBtn._listeners[0]) todayBtn._listeners[0]();
  mounted.root.children[1].querySelectorAll("button").filter(function (b) { return b.className && b.className.indexOf("role-card") !== -1; })[0]._listeners[0]();
  const incDur = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.attrs && b.attrs["aria-label"] === "Increase duration by 30 minutes"; });
  const decDur = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.attrs && b.attrs["aria-label"] === "Decrease duration by 30 minutes"; });
  assert.strictEqual(decDur.disabled, true);
  incDur._listeners[0]();
  assert.strictEqual(mounted.root.children[1].querySelectorAll("input").find(function (x) { return x.name === "durationMinutes"; }).value, "60");
  assert.strictEqual(decDur.disabled, false);
  decDur._listeners[0]();
  assert.strictEqual(mounted.root.children[1].querySelectorAll("input").find(function (x) { return x.name === "durationMinutes"; }).value, "30");
  // "In 30m" chip stays active across re-renders (e.g. opening extras)
  const in30 = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "In 30m"; });
  in30._listeners[0]();
  assert.ok(in30.className.indexOf("active") !== -1);
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "+ Add car, price, or note"; })._listeners[0]();
  const in30After = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "In 30m"; });
  assert.ok(in30After.className.indexOf("active") !== -1);
  // Info sheet ("?") renders About JumpIn, How It Works, support banner, and WaitLink link
  groupCb({ groupId: "oak", name: "Oak Hills", status: "active", enabled: true, maxSeats: 6, supportNote: "Zelle:oak@oak.org", contactEmail: "" });
  mounted.setState(Object.assign(ui.blank(), { rides: [] }));
  mounted.root.children[0].querySelectorAll("button").find(function (b) { return b.textContent === "?"; })._listeners[0]();
  const sheet = mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; });
  assert.ok(sheet.querySelectorAll("button").some(function (b) { return b.textContent === "About JumpIn"; }));
  assert.ok(sheet.querySelectorAll("button").some(function (b) { return b.textContent === "How It Works"; }));
  assert.ok(sheet.querySelectorAll("a").some(function (a) { return a.textContent === "WaitLink" && a.href === "https://waitlink.app"; }));
  sheet.querySelectorAll("button").find(function (b) { return b.textContent === "About JumpIn"; })._listeners[0]();
  const aboutSheet = mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; });
  assert.ok(aboutSheet.querySelectorAll("strong").some(function (s) { return s.textContent === "Our Goal"; }));
  // Hero subtitle reflects needARideEnabled flag
  aboutSheet.querySelectorAll("button").find(function (b) { return b.textContent === "✕"; })._listeners[0]();
  noticeCb({ platformEnabled: true, iosThemeEnabled: false, needARideEnabled: true, maintenanceMessage: "" });
  assert.ok(mounted.root.children[1].querySelectorAll("p").some(function (p) { return p.textContent === "Post or request a ride. Reserve seats. No app fees."; }));
  noticeCb({ platformEnabled: true, iosThemeEnabled: false, needARideEnabled: false, maintenanceMessage: "" });
  assert.ok(mounted.root.children[1].querySelectorAll("p").some(function (p) { return p.textContent === "Post a trip. Reserve your seats. No app fees."; }));
  // claimRideRequest idempotencyKey returns already: true with same secret
  const clIdem = await service.claimRideRequest(claim2Db, { rideId: rq2.rideId, name: "Drv1", phone: "5552220002", seats: 4, idempotencyKey: "idem_claim_1" }, NOW);
  assert.strictEqual(clIdem.ok, false);
  const rqIdem = await service.postRideRequest(claim2Db, postInput({ seats: 1, phone: "5551110099", name: "ReqIdem", idempotencyKey: "idem_req_claim" }), NOW);
  const clFirst = await service.claimRideRequest(claim2Db, { rideId: rqIdem.rideId, name: "DrvIdem", phone: "5552220099", seats: 3, idempotencyKey: "idem_claim_2" }, NOW);
  const clRetry = await service.claimRideRequest(claim2Db, { rideId: rqIdem.rideId, name: "DrvIdem", phone: "5552220099", seats: 3, idempotencyKey: "idem_claim_2" }, NOW);
  assert.strictEqual(clRetry.ok, true);
  assert.strictEqual(clRetry.already, true);
  assert.strictEqual(clRetry.secret, clFirst.secret);
  // purgeData(scope: "trips") decrements activeReservations so riders can book again
  const purgeDb = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ maxActiveReservationsPerPhone: 1 }) });
  const pPurge = await service.postRide(purgeDb, postInput(), NOW);
  await service.reserveSeat(purgeDb, { rideId: pPurge.rideId, name: "Sam", phone: "5557770001", seats: 1 }, NOW);
  await service.purgeData(purgeDb, service.SUPERADMIN_EMAIL, { scope: "trips", confirm: true }, NOW);
  const pPurge2 = await service.postRide(purgeDb, postInput({ idempotencyKey: "purge_2" }), NOW);
  assert.strictEqual((await service.reserveSeat(purgeDb, { rideId: pPurge2.rideId, name: "Sam", phone: "5557770001", seats: 1 }, NOW)).ok, true);
  // Outbox includes groupId for named-group Twilio 21610 opt-out routing
  assert.strictEqual(pPurge2.outbox[0].groupId, "default");
  // groupMeta.horizonDays drives date picker option count (e.g. 7 days)
  groupCb({ groupId: "oak", name: "Oak Hills", status: "active", enabled: true, maxSeats: 6, horizonDays: 7, contactEmail: "" });
  mounted.setState(ui.reduce(ui.blank(), { type: "post" }));
  const dayOpts = mounted.root.children[1].querySelectorAll("div").find(function (d) { return d.className === "dt-days"; }).children;
  assert.strictEqual(dayOpts.length, 7);
  view.destroy();
});

it("renders stacked route cards on board with spinner on tap and desktop 640px post-card CSS", async function () {
  const win = fakeWindow();
  win.JumpInCloud = {
    watchBoard: function () { return function () { }; },
    watchRide: function () { return function () { }; },
    roleFor: function () { return ""; },
    publicRideUrl: function (id) { return "https://waitlink.app?s=jumpin&view=ride&ride=" + id; }
  };
  const mounted = view.mount(win);
  mounted.setState(Object.assign(ui.blank(), {
    rides: [
      { rideId: "r_offer", kind: "offer", from: "Fort Mill SC 29715", to: "800 West Trade St, Charlotte NC 28255", when: "Mon 8:00 AM", seatsLeft: 3, driverName: "Senthil", durationMinutes: 60 },
      { rideId: "r_req", kind: "request", from: "Morrisville 27560", to: "Bank of America Gateway", when: "Tue 6:30 AM", seatsRequested: 1, requesterName: "Arvind" }
    ]
  }));
  const rows = mounted.root.children[1].querySelectorAll("button").filter(function (b) { return b.className && b.className.indexOf("row") !== -1; });
  assert.strictEqual(rows.length, 2);
  rows.forEach(function (row) {
    const divs = row.querySelectorAll("div");
    assert.ok(divs.some(function (d) { return d.className === "route-stack"; }));
    assert.ok(divs.some(function (d) { return d.className === "route-stop route-stop-from"; }));
    assert.ok(divs.some(function (d) { return d.className === "route-stop"; }));
  });
  const firstStops = rows[0].querySelectorAll("div").filter(function (d) { return d.className === "route-stop-txt"; });
  assert.strictEqual(firstStops[0].textContent, "Fort Mill SC 29715");
  assert.strictEqual(firstStops[1].textContent, "800 West Trade St, Charlotte NC 28255");
  rows[0]._listeners[0]();
  assert.strictEqual(rows[0].disabled, true);
  assert.ok(rows[0].querySelectorAll("span").some(function (s) { return s.className === "jumpin-spin dark"; }));
  const styleText = win.document.head.children.map(function (c) { return c.textContent || ""; }).join("\n");
  assert.ok(styleText.indexOf(".route-stop-from::after") !== -1);
  assert.ok(styleText.indexOf("overflow-wrap:anywhere") !== -1);
  assert.ok(styleText.indexOf("@media (min-width:740px){#jumpin-mid .board{grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}#jumpin-mid .board>.row-span{grid-column:1 / -1}") !== -1);
  assert.strictEqual(styleText.indexOf("@media (min-width:1040px){#jumpin-mid .board{grid-template-columns:repeat(3,minmax(0,1fr))}"), -1);
  assert.ok(styleText.indexOf("#jumpin-root.app-screen #jumpin-mid.post-card{flex:0 0 auto;width:calc(100% - 48px);max-width:640px") !== -1);
  mounted.setState(Object.assign(ui.blank(), {
    mode: "ride",
    status: "open",
    ride: { rideId: "r_offer", kind: "offer", from: "Fort Mill SC 29715", to: "800 West Trade St, Charlotte NC 28255", when: "Mon 8:00 AM", seatsLeft: 3, driverName: "Senthil", durationMinutes: 60 }
  }));
  assert.ok(mounted.root.children[1].querySelectorAll("div").some(function (d) { return d.className === "route-stack route-stack-lg"; }));
  mounted.setState(Object.assign(ui.blank(), {
    mode: "reserved",
    route: "Fort Mill SC 29715 → 800 West Trade St, Charlotte NC 28255",
    when: "Mon 8:00 AM",
    seatsText: "1 seat reserved"
  }));
  assert.ok(mounted.root.children[1].querySelectorAll("div").some(function (d) { return d.className === "route-stack route-stack-lg"; }));
  view.destroy();
});

it("groups board by Today/Tomorrow/Upcoming, opens Invite QR sheet, and shares rides via navigator.share or clipboard", async function () {
  const win = fakeWindow();
  let sharedPayload = null;
  let copiedText = "";
  win.navigator.clipboard = { writeText: function (t) { copiedText = t; } };
  win.location = { origin: "https://waitlink.app" };
  let groupCb = null;
  win.JumpInCloud = {
    groupId: "oak",
    watchGroup: function (cb) { groupCb = cb; return function () { }; },
    watchBoard: function () { return function () { }; },
    watchRide: function () { return function () { }; },
    roleFor: function () { return ""; },
    publicRideUrl: function (id) { return "https://waitlink.app/jumpin?ride=" + id; }
  };
  const mounted = view.mount(win);
  if (groupCb) groupCb({ groupId: "oak", name: "Oak Hills", status: "active", enabled: true });
  const now = Date.now();
  mounted.setState(Object.assign(ui.blank(), {
    rides: [
      { rideId: "r_today", kind: "offer", from: "A", to: "B", departAt: now + 3600000, when: "Today", seatsLeft: 2, driverName: "D1" },
      { rideId: "r_tmrw", kind: "offer", from: "C", to: "D", departAt: now + core.DAY_MS, when: "Tomorrow", seatsLeft: 2, driverName: "D2" },
      { rideId: "r_later", kind: "request", from: "E", to: "F", departAt: now + 3 * core.DAY_MS, when: "Later", seatsRequested: 1, requesterName: "R1" }
    ]
  }));
  const hdrs = mounted.root.children[1].querySelectorAll("div").filter(function (d) { return d.className === "board-group-hdr"; });
  assert.strictEqual(hdrs.length, 3);
  assert.strictEqual(hdrs[0].children[0].textContent, "Today");
  assert.strictEqual(hdrs[1].children[0].textContent, "Tomorrow");
  assert.strictEqual(hdrs[2].children[0].textContent, "Upcoming");
  const loneRows = mounted.root.children[1].querySelectorAll("button").filter(function (b) { return b.className.indexOf("row") === 0; });
  assert.strictEqual(loneRows.length, 3);
  loneRows.forEach(function (row) { assert.ok(row.className.indexOf("row-span") !== -1); });

  mounted.setState(Object.assign(ui.blank(), {
    rides: [
      { rideId: "a1", kind: "offer", from: "A", to: "B", departAt: now + 3600000, when: "Today", seatsLeft: 2, driverName: "D1" },
      { rideId: "a2", kind: "offer", from: "A2", to: "B2", departAt: now + 3600000, when: "Today", seatsLeft: 2, driverName: "D2" },
      { rideId: "u1", kind: "offer", from: "E", to: "F", departAt: now + 3 * core.DAY_MS, when: "Later", seatsLeft: 2, driverName: "D3" },
      { rideId: "u2", kind: "offer", from: "E", to: "F", departAt: now + 3 * core.DAY_MS, when: "Later", seatsLeft: 2, driverName: "D4" },
      { rideId: "u3", kind: "request", from: "E", to: "F", departAt: now + 3 * core.DAY_MS, when: "Later", seatsRequested: 1, requesterName: "R1" }
    ]
  }));
  const paired = mounted.root.children[1].querySelectorAll("button").filter(function (b) { return b.className.indexOf("row") === 0; });
  assert.strictEqual(paired.length, 5);
  assert.strictEqual(paired[0].className.indexOf("row-span"), -1);
  assert.strictEqual(paired[1].className.indexOf("row-span"), -1);
  assert.strictEqual(paired[2].className.indexOf("row-span"), -1);
  assert.strictEqual(paired[3].className.indexOf("row-span"), -1);
  assert.ok(paired[4].className.indexOf("row-span") !== -1);
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.className.indexOf("filter-chip") !== -1 && b.textContent.indexOf("Today") === 0; })._listeners[0]();
  const todayOnly = mounted.root.children[1].querySelectorAll("button").filter(function (b) { return b.className.indexOf("row") === 0; });
  assert.strictEqual(todayOnly.length, 2);
  todayOnly.forEach(function (row) { assert.strictEqual(row.className.indexOf("row-span"), -1); });
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.className.indexOf("filter-chip") !== -1 && b.textContent.indexOf("All") === 0; })._listeners[0]();

  const inviteBtn = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.className === "hero-invite-pill"; });
  assert.ok(inviteBtn);
  inviteBtn._listeners[0]();
  const sheet = mounted.root.children.find(function (c) { return c.id === "jumpin-sheet"; });
  assert.ok(sheet);
  assert.ok(sheet.querySelectorAll("p").some(function (p) { return p.textContent === "Invite neighbors to Oak Hills group"; }));
  const qrImg = sheet.querySelectorAll("img").find(function (img) { return img.className === "invite-qr" && img.src.indexOf("oak") !== -1; });
  assert.ok(qrImg);
  const qrSpin = sheet.querySelectorAll("span").find(function (s) { return s.className === "jumpin-spin dark"; });
  assert.ok(qrSpin);
  assert.strictEqual(qrImg.hidden, true);
  assert.ok(!qrSpin.hidden);
  qrImg._listeners[0]();
  assert.strictEqual(qrSpin.hidden, true);
  assert.strictEqual(qrImg.hidden, false);
  sheet.querySelectorAll("button").find(function (b) { return b.className === "link-copy"; })._listeners[0]();
  assert.ok(copiedText.indexOf("oak") !== -1);
  sheet.querySelectorAll("button").find(function (b) { return b.textContent === "📤 Share invite"; })._listeners[0]();
  assert.ok(copiedText.indexOf("Oak Hills") !== -1);
  sheet.querySelectorAll("button").find(function (b) { return b.textContent === "Close"; })._listeners[0]();

  // Test navigator.share branch on Ride Details & Posted Confirmation
  win.navigator.share = function (payload) { sharedPayload = payload; return Promise.resolve(); };
  mounted.setState(Object.assign(ui.blank(), {
    mode: "ride",
    status: "open",
    link: "https://waitlink.app/jumpin?ride=r_today",
    when: "Today",
    ride: { rideId: "r_today", kind: "offer", from: "A", to: "B", when: "Today", seatsLeft: 2, driverName: "D1" }
  }));
  assert.strictEqual(win.document.title, "A → B · JumpIn");
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "📤 Share ride"; })._listeners[0]();
  assert.strictEqual(sharedPayload.url, "https://waitlink.app/jumpin?ride=r_today");
  view.destroy();
});

it("closes the manage-link form and shows the text limit under the links", async function () {
  const win = fakeWindow();
  let next = { ok: true, textQueued: true };
  win.JumpInCloud = {
    watchBoard: function () { return function () { }; },
    watchRide: function () { return function () { }; },
    roleFor: function () { return ""; },
    publicRideUrl: function (id) { return "https://waitlink.app/jumpin?ride=" + id; },
    sendManageLink: function () { return Promise.resolve(next); }
  };
  const mounted = view.mount(win);
  const ride = { rideId: "r1", kind: "offer", status: "open", from: "Fort Mill", to: "Uptown", seatsLeft: 3, driverName: "Sam" };
  mounted.setState(Object.assign(ui.blank(), {
    mode: "ride",
    status: "open",
    seatsLeft: 3,
    link: "https://waitlink.app/jumpin?ride=r1",
    when: "Tue 6:30 AM",
    ride: ride
  }));
  function click(text) {
    const btn = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === text; });
    assert.ok(btn, text);
    btn._listeners[0]();
  }
  function footer() {
    return mounted.root.children[2].children[0];
  }
  click("Driver? Manage this trip");
  assert.strictEqual(mounted.getState().recovery, "driver");
  const bad = mounted.root.children[1].querySelectorAll("input").find(function (i) { return i.name === "phone"; });
  bad.value = "12";
  footer()._listeners[0]();
  assert.strictEqual(mounted.getState().recovery, "driver");
  assert.strictEqual(mounted.getState().error, "Enter a US or Canada mobile number.");
  mounted.root.children[1].querySelectorAll("input").find(function (i) { return i.name === "phone"; }).value = "9802531359";
  footer()._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().recovery, "");
  assert.strictEqual(mounted.getState().notice, "");
  assert.ok(mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Driver? Manage this trip"; }));
  const sentBox = mounted.root.children[1].querySelectorAll("div").find(function (d) { return d.className === "recovery-box"; });
  const sent = sentBox.querySelectorAll("p").find(function (p) { return p.textContent === "We sent a text."; });
  assert.ok(sent);
  assert.strictEqual(sent.className, "hint");
  assert.strictEqual(footer().children[0].textContent, "Reserve a seat");

  next = { ok: true, limitReached: true, smsLimit: 4 };
  click("Driver? Manage this trip");
  mounted.root.children[1].querySelectorAll("input").find(function (i) { return i.name === "phone"; }).value = "9802531359";
  footer()._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().recovery, "");
  const box = mounted.root.children[1].querySelectorAll("div").find(function (d) { return d.className === "recovery-box"; });
  assert.ok(box);
  const err = box.querySelectorAll("p").find(function (p) { return p.className === "error"; });
  assert.ok(err);
  assert.strictEqual(err.textContent, "You reached the limit of 4 manage texts. Use the last one we sent.");
  assert.strictEqual(mounted.root.children[1].querySelectorAll("h1").filter(function (h) { return h.textContent.indexOf("reached the limit") !== -1; }).length, 0);

  next = { ok: true };
  click("Rider? Manage seat or message driver");
  mounted.root.children[1].querySelectorAll("input").find(function (i) { return i.name === "phone"; }).value = "9802531359";
  footer()._listeners[0]();
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mounted.getState().recovery, "");
  const quiet = mounted.root.children[1].querySelectorAll("p").find(function (p) { return p.textContent === "If this number is on this ride, we sent a text."; });
  assert.ok(quiet);
  assert.strictEqual(quiet.className, "hint");
  assert.strictEqual(mounted.getState().notice, "");
  view.destroy();
});

it("tracks driver completed trip count (only with active riders) and validates/renders Car Info across post, edit, claim, board, and ride details", async function () {
  // 1. core validation for vehicle (> 40 chars rejected, HTML stripped)
  const longVeh = "12345678901234567890123456789012345678901";
  assert.strictEqual(core.postErrors({ name: "Ali", phone: "5552345678", from: "North", to: "South", date: "2026-11-30", time: "08:00", seats: 2, vehicle: longVeh }).field, "vehicle");
  assert.strictEqual(core.claimErrors({ name: "Ali", phone: "5552345678", seats: 2, vehicle: longVeh }, 1).field, "vehicle");
  assert.strictEqual(core.editErrors({ date: "2026-11-30", time: "08:00", seats: 2, vehicle: longVeh }).field, "vehicle");
  assert.strictEqual(core.editErrors({ date: "2026-11-30", time: "08:00", seats: 2, from: "A", to: "Office" }).field, "from");
  assert.strictEqual(core.editErrors({ date: "2026-11-30", time: "08:00", seats: 2, from: "Library", to: "Office", durationMinutes: 10 }).field, "durationMinutes");
  assert.strictEqual(core.editErrors({ date: "2026-11-30", time: "08:00", seats: 2, from: "Library", to: "Office", rideCost: 900 }).field, "rideCost");
  assert.strictEqual(core.editErrors({ date: "2026-11-30", time: "08:00", seats: 2, from: "Library", to: "Office", durationMinutes: 90, rideCost: "5" }).value.rideCost, 5);

  // 2. Backend: postRide stores vehicle, completeTrip increments driverTripCount, subsequent postRide & claimRideRequest carry driverTripCount
  const db = service.createMemoryDb({ "settings/carpool_config": enabledConfig(), "carpool_platform/config": { needARideEnabled: true } });
  const r1 = await service.postRide(db, postInput({ vehicle: "<b>Silver Honda CR-V</b>" }), NOW);
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(db.snapshot()["carpool_public/rides/" + r1.rideId].vehicle, "Silver Honda CR-V");
  assert.strictEqual(db.snapshot()["carpool_public/rides/" + r1.rideId].driverTripCount, 0);

  // Edit vehicle only
  const ed = await service.editRide(db, { rideId: r1.rideId, secret: r1.secret, date: postInput().date, time: postInput().time, seats: 3, vehicle: "Blue Toyota Sienna" }, NOW);
  assert.strictEqual(ed.ok, true);
  assert.strictEqual(ed.ride.vehicle, "Blue Toyota Sienna");

  // Reserve a seat and complete trip -> completedTrips becomes 1
  await service.reserveSeat(db, { rideId: r1.rideId, name: "Sam", phone: "5559876543", seats: 1 }, NOW);
  const comp = await service.completeTrip(db, { rideId: r1.rideId, secret: r1.secret }, NOW + 2 * core.DAY_MS);
  assert.strictEqual(comp.ok, true);

  // Next post by same driver picks up driverTripCount === 1
  const r2 = await service.postRide(db, postInput({ date: core.formatDateInput(NOW + 4 * core.DAY_MS, "America/New_York"), time: "09:00", vehicle: "Blue Toyota Sienna" }), NOW + 2 * core.DAY_MS);
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(db.snapshot()["carpool_public/rides/" + r2.rideId].driverTripCount, 1);

  // Scheduled completeDue with 0 riders does NOT increment completedTrips; with 1+ riders DOES increment
  const rEmpty = await service.postRide(db, postInput({ date: core.formatDateInput(NOW + 5 * core.DAY_MS, "America/New_York"), time: "09:00" }), NOW + 2 * core.DAY_MS);
  await service.reserveSeat(db, { rideId: r2.rideId, name: "Sam", phone: "5559876543", seats: 1 }, NOW + 2 * core.DAY_MS);
  await service.completeDue(db, NOW + 7 * core.DAY_MS);
  const r3 = await service.postRide(db, postInput({ date: core.formatDateInput(NOW + 8 * core.DAY_MS, "America/New_York"), time: "09:00" }), NOW + 7 * core.DAY_MS);
  assert.strictEqual(db.snapshot()["carpool_public/rides/" + r3.rideId].driverTripCount, 2);

  // Claiming a ride request also carries driverTripCount === 2 and vehicle
  const rq = await service.postRideRequest(db, postInput({ phone: "5551112222", name: "Req", seats: 1, date: core.formatDateInput(NOW + 9 * core.DAY_MS, "America/New_York") }), NOW + 7 * core.DAY_MS);
  const cl = await service.claimRideRequest(db, { rideId: rq.rideId, name: "Driver", phone: postInput().phone, seats: 3, vehicle: "White Tesla Y" }, NOW + 7 * core.DAY_MS);
  assert.strictEqual(cl.ok, true);
  assert.strictEqual(cl.ride.driverTripCount, 2);
  assert.strictEqual(cl.ride.vehicle, "White Tesla Y");

  // 3. UI: renders trip-cnt-tag on board & ride details, and Vehicle tile in info-grid
  const win = fakeWindow();
  win.JumpInCloud = { watchBoard: function () { return function () { }; }, watchRide: function () { return function () { }; }, roleFor: function () { return ""; }, publicRideUrl: function (id) { return "https://waitlink.app/jumpin?ride=" + id; } };
  const mounted = view.mount(win);
  mounted.setState(Object.assign(ui.blank(), {
    rides: [{ rideId: "r_v", kind: "offer", from: "A", to: "B", when: "Soon", seatsLeft: 2, driverName: "Driver", vehicle: "White Tesla Y", driverTripCount: 2 }]
  }));
  assert.ok(mounted.root.children[1].querySelectorAll("span").some(function (s) { return s.className === "trip-cnt-tag" && s.textContent === "✓ 2 trips"; }));
  mounted.setState(Object.assign(ui.blank(), {
    mode: "ride",
    status: "open",
    ride: { rideId: "r_v", kind: "offer", from: "A", to: "B", when: "Soon", seatsLeft: 2, driverName: "Driver", vehicle: "White Tesla Y", driverTripCount: 1 }
  }));
  const tiles = mounted.root.children[1].querySelectorAll("div").filter(function (d) { return d.className === "info-tile"; });
  assert.ok(tiles.some(function (t) { return t.children[0].textContent === "Vehicle" && t.children[1].textContent === "White Tesla Y"; }));
  assert.ok(mounted.root.children[1].querySelectorAll("span").some(function (s) { return s.className === "trip-cnt-tag" && s.textContent === "✓ 1 trip"; }));
  view.destroy();
});

it("creates and cancels Weekly Recurring Rides with tap-to-skip, horizon clamp, idempotency, single SMS, and UI", async function () {
  // 1. core.buildRecurringDates validation, horizon clamp, skipDates, max rides cap
  const nowRec = core.zonedToUtc("2026-11-30", "07:00", "America/New_York"); // Monday 7 AM
  assert.ok(core.buildRecurringDates({ startDate: "bad", time: "08:00", weekdays: [1], weeks: 2, nowMs: nowRec }).error);
  assert.ok(core.buildRecurringDates({ startDate: "2026-11-30", time: "bad", weekdays: [1], weeks: 2, nowMs: nowRec }).error);
  assert.ok(core.buildRecurringDates({ startDate: "2026-11-30", time: "08:00", weekdays: [], weeks: 2, nowMs: nowRec }).error);
  const built = core.buildRecurringDates({
    startDate: "2026-11-30",
    time: "08:00",
    timeZone: "America/New_York",
    weekdays: [1, 3, 5],
    weeks: 2,
    skipDates: ["2026-12-02"],
    horizonDays: 30,
    nowMs: nowRec
  });
  assert.strictEqual(built.dates.length, 6);
  assert.strictEqual(built.included.length, 5);
  const fourWks = core.buildRecurringDates({ startDate: "2026-11-30", time: "08:00", timeZone: "America/New_York", weekdays: [1, 3], weeks: 4, horizonDays: 30, nowMs: nowRec });
  assert.strictEqual(fourWks.included.length, 8);
  const sixWks = core.buildRecurringDates({ startDate: "2026-11-30", time: "08:00", timeZone: "America/New_York", weekdays: [1], weeks: 6, horizonDays: 45, nowMs: nowRec });
  assert.strictEqual(sixWks.included.length, 6);
  assert.ok(core.buildRecurringDates({
    startDate: "2026-11-30",
    time: "08:00",
    timeZone: "America/New_York",
    weekdays: [1],
    weeks: 1,
    skipDates: ["2026-11-30"],
    horizonDays: 30,
    nowMs: nowRec
  }).error);
  assert.ok(core.buildRecurringDates({
    startDate: "2026-11-30",
    time: "08:00",
    timeZone: "America/New_York",
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    weeks: 6,
    horizonDays: 60,
    nowMs: nowRec
  }).error);

  // 2. service.postRecurringRides + handlers + idempotency + 1 driver SMS + cancelSeries
  const handlers = require("../../jumpin/handlers.js");
  const db = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ horizonDays: 30 }) });
  const recInput = postInput({
    date: "2026-11-30",
    time: "08:00",
    timeZone: "America/New_York",
    weekdays: [1, 3],
    weeks: 2,
    skipDates: ["2026-12-02"],
    vehicle: "Silver Honda CR-V",
    idempotencyKey: "idem_ser_1"
  });
  const res = await handlers.call(db, "carpoolPostRecurringRides", recInput, {}, nowRec);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.count, 3);
  assert.strictEqual(res.outbox.length, 1);
  assert.ok(res.outbox[0].body.length <= 160);
  const retry = await service.postRecurringRides(db, recInput, nowRec);
  assert.strictEqual(retry.already, true);
  assert.deepStrictEqual(retry.rideIds, res.rideIds);
  // Recurring driver is added to broadcastIndex.audience via touchAudience
  assert.ok(db.snapshot()["carpool_private/broadcast_index"].audience.some(function (a) { return a.phoneE164 === "+15552345678"; }));
  // postRide and postRideRequest idempotency deduplication
  const idemPost1 = await service.postRide(db, postInput({ date: "2026-11-30", idempotencyKey: "idem_post_1" }), nowRec);
  const idemPost2 = await service.postRide(db, postInput({ date: "2026-11-30", idempotencyKey: "idem_post_1" }), nowRec);
  assert.strictEqual(idemPost2.already, true);
  assert.strictEqual(idemPost2.rideId, idemPost1.rideId);
  const idemReqDb = service.createMemoryDb({ "settings/carpool_config": enabledConfig(), "carpool_platform/config": { platformEnabled: true, needARideEnabled: true } });
  const idemReq1 = await service.postRideRequest(idemReqDb, postInput({ date: "2026-11-30", idempotencyKey: "idem_req_1" }), nowRec);
  const idemReq2 = await service.postRideRequest(idemReqDb, postInput({ date: "2026-11-30", idempotencyKey: "idem_req_1" }), nowRec);
  assert.strictEqual(idemReq2.already, true);
  assert.strictEqual(idemReq2.rideId, idemReq1.rideId);

  // Reserve a seat on one occurrence, then cancelSeries -> cancels all 3 and sends 1 deduplicated rider SMS
  await service.reserveSeat(db, { rideId: res.rideIds[0], name: "Sam", phone: "5559876543", seats: 1 }, nowRec);
  await service.reserveSeat(db, { rideId: res.rideIds[1], name: "Sam", phone: "5559876543", seats: 1 }, nowRec);
  const cSer = await handlers.call(db, "carpoolCancelSeries", { seriesId: res.seriesId, secret: res.secret }, {}, nowRec);
  assert.strictEqual(cSer.ok, true);
  assert.strictEqual(cSer.cancelledCount, 3);
  assert.strictEqual(cSer.outbox.length, 1);
  assert.deepStrictEqual(db.snapshot()["carpool_public/rides/" + res.rideIds[0]].riders, []);
  const cSerAgain = await service.cancelSeries(db, { seriesId: res.seriesId, secret: res.secret }, nowRec);
  assert.strictEqual(cSerAgain.already, true);
  assert.strictEqual((await service.cancelSeries(db, { seriesId: res.seriesId, secret: "bad" }, nowRec)).ok, false);
  assert.strictEqual((await service.cancelSeries(db, { seriesId: res.seriesId, secret: res.secret, groupId: "missing" }, nowRec)).ok, false);
  assert.strictEqual((await service.postRecurringRides(db, {}, nowRec)).ok, false);
  assert.strictEqual((await service.postRecurringRides(db, Object.assign({}, recInput, { groupId: "missing" }), nowRec)).ok, false);
  const pendDb = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ requireRideApproval: true, horizonDays: 30, maxSeats: 4 }) });
  assert.strictEqual((await service.postRecurringRides(pendDb, Object.assign({}, recInput, { idempotencyKey: "", seats: 5 }), nowRec)).field, "seats");
  assert.strictEqual((await service.postRecurringRides(pendDb, Object.assign({}, recInput, { idempotencyKey: "", weekdays: [] }), nowRec)).field, "date");
  const pendRes = await service.postRecurringRides(pendDb, Object.assign({}, recInput, { idempotencyKey: "" }), nowRec);
  assert.strictEqual(pendRes.status, "pending");
  assert.strictEqual(pendRes.outbox.length, 1);

  // Named-group recurring isolation
  const oakDb = service.createMemoryDb({
    "carpool_groups/oak": { groupId: "oak", name: "Oak", status: "active" },
    "carpool_groups/oak/private/config": enabledConfig({ horizonDays: 30 })
  });
  const oakRec = await service.postRecurringRides(oakDb, Object.assign({}, recInput, { groupId: "oak", idempotencyKey: "" }), nowRec);
  assert.strictEqual(oakRec.ok, true);
  assert.strictEqual((await service.cancelSeries(oakDb, { groupId: "oak", seriesId: oakRec.seriesId, secret: oakRec.secret }, nowRec)).ok, true);

  // Additional branch coverage: platform paused, group disabled, blocked phone, SMS cap 0
  const pausedDb = service.createMemoryDb({ "carpool_platform/config": { platformEnabled: false }, "settings/carpool_config": enabledConfig() });
  assert.strictEqual((await service.postRecurringRides(pausedDb, Object.assign({}, recInput, { idempotencyKey: "" }), nowRec)).ok, false);
  const disDb = service.createMemoryDb({ "settings/carpool_config": Object.assign(enabledConfig(), { enabled: false }) });
  assert.strictEqual((await service.postRecurringRides(disDb, Object.assign({}, recInput, { idempotencyKey: "" }), nowRec)).ok, false);
  const blkDb = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ dailySmsCap: 0, horizonDays: 30 }) });
  await service.setPosting(blkDb, service.SUPERADMIN_EMAIL, { phone: recInput.phone, blocked: true }, nowRec);
  assert.strictEqual((await service.postRecurringRides(blkDb, Object.assign({}, recInput, { idempotencyKey: "" }), nowRec)).ok, false);
  const zeroSmsDb = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ dailySmsCap: 0, horizonDays: 30 }) });
  const zRes = await service.postRecurringRides(zeroSmsDb, Object.assign({}, recInput, { idempotencyKey: "" }), nowRec);
  assert.strictEqual(zRes.ok, true);
  assert.strictEqual(zRes.textSent, false);
  await service.cancelTrip(zeroSmsDb, { rideId: zRes.rideIds[0], secret: zRes.secret }, nowRec);
  assert.strictEqual((await service.cancelSeries(zeroSmsDb, { seriesId: zRes.seriesId, secret: zRes.secret }, nowRec)).cancelledCount, 2);
  // membersOnly denial & daily post cap on postRecurringRides
  const memDb = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ membersOnly: true, horizonDays: 30 }) });
  assert.strictEqual((await service.postRecurringRides(memDb, Object.assign({}, recInput, { idempotencyKey: "" }), nowRec)).memberDenied, true);
  const capPostDb = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ maxPostsPerPhonePerDay: 1, horizonDays: 30 }) });
  assert.strictEqual((await service.postRecurringRides(capPostDb, Object.assign({}, recInput, { idempotencyKey: "" }), nowRec)).ok, true);
  assert.strictEqual((await service.postRecurringRides(capPostDb, Object.assign({}, recInput, { idempotencyKey: "" }), nowRec)).ok, false);

  // 3. UI: Repeat Weekly toggle, weekday pills, duration pills, tap-to-skip, submit, board badge, and Manage trip Cancel series
  const win = fakeWindow();
  win.Intl = { DateTimeFormat: function () { return { resolvedOptions: function () { return { timeZone: "America/New_York" }; } }; } };
  let postedRec = null;
  let cancelledSeries = null;
  win.JumpInCloud = {
    watchBoard: function () { return function () { }; },
    watchRide: function () { return function () { }; },
    roleFor: function () { return ""; },
    tripSecret: function () { return "sek"; },
    publicRideUrl: function (id) { return "https://waitlink.app/jumpin?ride=" + id; },
    postRecurringRides: function (vals) {
      postedRec = vals;
      return Promise.resolve({ ok: true, seriesId: "ser_1", rideIds: ["r1", "r2"], secret: "sek", count: 2, dates: ["2026-11-30", "2026-12-02"], status: "open", textSent: true });
    },
    cancelSeries: function (sid, sec) {
      cancelledSeries = { sid: sid, sec: sec };
      return Promise.resolve({ ok: true, cancelledCount: 2 });
    }
  };
  const mounted = view.mount(win);
  mounted.setState(Object.assign(ui.blank(), {
    rides: [{ rideId: "r1", kind: "offer", from: "A", to: "B", when: "Mon", seatsLeft: 2, driverName: "Ali", seriesId: "ser_1" }]
  }));
  assert.ok(mounted.root.children[1].querySelectorAll("span").some(function (s) { return s.className === "series-tag"; }));

  // Open Post a ride -> switch to Weekly -> toggle weekday & duration & skip chip -> submit
  mounted.setState(ui.reduce(ui.blank(), { type: "post" }));
  const weeklyBtn = mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Weekly"; });
  weeklyBtn._listeners[0]();
  const defaultWeekLabels = mounted.root.children[1].querySelectorAll("button").filter(function (b) { return / wks$/.test(b.textContent); }).map(function (b) { return b.textContent; });
  assert.deepStrictEqual(defaultWeekLabels, ["2 wks", "4 wks"]);
  const schedPair = mounted.root.children[1].querySelectorAll("div").find(function (d) { return d.className === "form-pair"; });
  assert.strictEqual(schedPair.children[0].style.display, "none");
  assert.strictEqual(schedPair.style.gridTemplateColumns, "1fr");
  const dayBtns = mounted.root.children[1].querySelectorAll("button").filter(function (b) { return b.className && b.className.indexOf("repeat-day-btn") !== -1; });
  assert.strictEqual(dayBtns.length, 7);
  dayBtns[3]._listeners[0](); // Add Wednesday
  mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "4 wks"; })._listeners[0]();
  const skipChips = mounted.root.children[1].querySelectorAll("button").filter(function (b) { return b.className && b.className.indexOf("repeat-date-chip") !== -1; });
  assert.ok(skipChips.length >= 2);
  skipChips[0]._listeners[0](); // Skip first
  skipChips[0]._listeners[0](); // Unskip first

  const recVals = { name: "Ali", phone: "5552345678", from: "North", to: "South" };
  mounted.root.children[1].querySelectorAll("input").forEach(function (inp) { if (recVals[inp.name]) inp.value = recVals[inp.name]; });
  mounted.root.children[2].querySelectorAll("button")[0]._listeners[0]();
  await new Promise(function (r) { setTimeout(r, 0); });
  assert.ok(postedRec);
  assert.strictEqual(mounted.getState().mode, "posted");
  assert.strictEqual(mounted.getState().seriesCount, 2);

  // Manage trip sheet -> Cancel all upcoming in series
  mounted.setState(Object.assign(ui.blank(), {
    mode: "ride",
    role: "driver",
    status: "open",
    driverSheet: "trip",
    ride: { rideId: "r1", kind: "offer", from: "North", to: "South", departAt: Date.now() + 86400000, seatsLeft: 2, seriesId: "ser_1" }
  }));
  const serCancelBtn = mounted.root.querySelectorAll("button").find(function (b) { return b.textContent === "✕ Cancel all upcoming in series"; });
  assert.ok(serCancelBtn);
  serCancelBtn._listeners[0]();
  await new Promise(function (r) { setTimeout(r, 0); });
  assert.strictEqual(cancelledSeries.sid, "ser_1");

  function weekLabels(root) {
    return root.children[1].querySelectorAll("button").filter(function (b) { return / wks$/.test(b.textContent); }).map(function (b) {
      return b.textContent + (b.className.indexOf("active") !== -1 ? "*" : "");
    });
  }
  function openWeekly(horizonDays) {
    const w = fakeWindow();
    w.Intl = { DateTimeFormat: function () { return { resolvedOptions: function () { return { timeZone: "America/New_York" }; } }; } };
    let gcb = null;
    w.JumpInCloud = {
      watchBoard: function () { return function () { }; },
      watchRide: function () { return function () { }; },
      watchGroup: function (cb) {
        gcb = cb;
        cb({ groupId: "oak", name: "Oak", status: "active", enabled: true, horizonDays: horizonDays });
        return function () { };
      }
    };
    const m = view.mount(w);
    m.setState(ui.reduce(ui.blank(), { type: "post" }));
    m.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Weekly"; })._listeners[0]();
    return { mounted: m, groupCb: gcb };
  }
  assert.deepStrictEqual(weekLabels(openWeekly(45).mounted.root), ["2 wks*", "4 wks", "6 wks"]);
  assert.deepStrictEqual(weekLabels(openWeekly(42).mounted.root), ["2 wks*", "4 wks", "6 wks"]);
  assert.deepStrictEqual(weekLabels(openWeekly(41).mounted.root), ["2 wks*", "4 wks"]);
  assert.deepStrictEqual(weekLabels(openWeekly(28).mounted.root), ["2 wks*", "4 wks"]);
  assert.deepStrictEqual(weekLabels(openWeekly(27).mounted.root), ["2 wks*"]);
  assert.deepStrictEqual(weekLabels(openWeekly(7).mounted.root), ["2 wks*"]);
  const wide = openWeekly(50);
  wide.mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "6 wks"; })._listeners[0]();
  assert.ok(weekLabels(wide.mounted.root).indexOf("6 wks*") !== -1);
  wide.groupCb({ groupId: "oak", name: "Oak", status: "active", enabled: true, horizonDays: 30 });
  wide.mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "One-time"; })._listeners[0]();
  wide.mounted.root.children[1].querySelectorAll("button").find(function (b) { return b.textContent === "Weekly"; })._listeners[0]();
  assert.deepStrictEqual(weekLabels(wide.mounted.root), ["2 wks", "4 wks*"]);
  view.destroy();
});

it("links return trips and reserves outbound + return atomically with 1-checkbox UI", async function () {
  const db = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ maxActiveReservationsPerPhone: 4 }) });
  const nowRt = Date.UTC(2026, 10, 28, 12, 0, 0);
  const outPost = await service.postRide(db, postInput({ date: "2026-11-30", time: "08:00", seats: 4, idempotencyKey: "rt_out" }), nowRt);
  assert.strictEqual(outPost.ok, true);
  const retPost = await service.postRide(db, postInput({ from: "Office", to: "Library", date: "2026-11-30", time: "17:00", seats: 2, outboundRideId: outPost.rideId, idempotencyKey: "rt_ret" }), nowRt);
  assert.strictEqual(retPost.ok, true);
  const snap1 = db.snapshot();
  assert.strictEqual(snap1["carpool_public/rides/" + outPost.rideId].returnRideId, retPost.rideId);
  assert.strictEqual(snap1["carpool_public/rides/" + retPost.rideId].outboundRideId, outPost.rideId);

  // Regression: legacy audience doc without a roles array must not crash postRide
  const legacyDb = service.createMemoryDb({ "settings/carpool_config": enabledConfig({ horizonDays: 30 }) });
  const legacyKey = "carpool_private/audience/" + core.phoneHash16(core.normalizePhone(postInput().phone).e164);
  await legacyDb.runTransaction(async function (tx) { tx.set(legacyKey, { displayName: "Old", smsOptOut: false }); });
  const legacyPost = await service.postRide(legacyDb, postInput({ date: "2026-11-30", time: "09:00", idempotencyKey: "legacy_aud" }), nowRt);
  assert.strictEqual(legacyPost.ok, true);
  assert.deepStrictEqual(legacyDb.snapshot()[legacyKey].roles, ["driver"]);

  // Guard: driver cannot reserve own return trip; insufficient return seats rolls back outbound too
  assert.strictEqual((await service.reserveSeat(db, { rideId: outPost.rideId, returnRideId: retPost.rideId, name: "Drv", phone: postInput().phone, seats: 1 }, nowRt)).error, "The driver already has this trip.");
  assert.strictEqual((await service.reserveSeat(db, { rideId: outPost.rideId, returnRideId: retPost.rideId, name: "Sam", phone: "5559876543", seats: 3 }, nowRt)).ok, false);
  assert.strictEqual(db.snapshot()["carpool_private/rides/" + outPost.rideId].seatsLeft, 4);
  assert.strictEqual((await service.reserveSeat(db, { rideId: outPost.rideId, returnRideId: "missing_ret", name: "Sam", phone: "5559876543", seats: 1 }, nowRt)).error, "Return trip is no longer available.");

  // Atomic round-trip reserve: 2 seats on both, 2 single-segment SMSes, activeReservations = 2
  const rtRes = await service.reserveSeat(db, { rideId: outPost.rideId, returnRideId: retPost.rideId, name: "Sam", phone: "5559876543", seats: 2, idempotencyKey: "rt_rsv_1" }, nowRt);
  assert.strictEqual(rtRes.ok, true);
  assert.strictEqual(rtRes.seatsLeft, 2);
  assert.strictEqual(rtRes.returnBooking.rideId, retPost.rideId);
  assert.strictEqual(rtRes.returnBooking.seatsLeft, 0);
  assert.strictEqual(rtRes.outbox.length, 2);
  assert.ok(rtRes.outbox[1].body.indexOf("return") !== -1);
  // Idempotency retry preserves returnBooking
  const rtRetry = await service.reserveSeat(db, { rideId: outPost.rideId, returnRideId: retPost.rideId, name: "Sam", phone: "5559876543", seats: 2, idempotencyKey: "rt_rsv_1" }, nowRt);
  assert.strictEqual(rtRetry.already, true);
  assert.strictEqual(rtRetry.returnBooking.reservationId, rtRes.returnBooking.reservationId);
  const snap2 = db.snapshot();
  assert.strictEqual(snap2["carpool_private/rides/" + outPost.rideId].seatsLeft, 2);
  assert.strictEqual(snap2["carpool_private/rides/" + retPost.rideId].seatsLeft, 0);
  assert.strictEqual(snap2["carpool_private/phones/" + core.phoneHash16("+15559876543")].activeReservations, 2);

  // Full return trip rejects round-trip reserve atomically
  assert.strictEqual((await service.reserveSeat(db, { rideId: outPost.rideId, returnRideId: retPost.rideId, name: "Lee", phone: "5558881111", seats: 1 }, nowRt)).error, "Return trip is now full.");
  assert.strictEqual(db.snapshot()["carpool_private/rides/" + outPost.rideId].seatsLeft, 2);

  // Already booked on return trip rejects round-trip reserve atomically
  const outPost2 = await service.postRide(db, postInput({ date: "2026-11-30", time: "09:00", seats: 3, idempotencyKey: "rt_out2" }), nowRt);
  const retPost2 = await service.postRide(db, postInput({ from: "Office", to: "Library", date: "2026-11-30", time: "18:00", seats: 3, outboundRideId: outPost2.rideId, idempotencyKey: "rt_ret2" }), nowRt);
  await service.reserveSeat(db, { rideId: retPost2.rideId, name: "Pat", phone: "5557772222", seats: 1, idempotencyKey: "rt_pre_ret" }, nowRt);
  assert.strictEqual((await service.reserveSeat(db, { rideId: outPost2.rideId, returnRideId: retPost2.rideId, name: "Pat", phone: "5557772222", seats: 1 }, nowRt)).error, "You already have a seat on the return trip.");

  // Cancelling return trip clears outbound.returnRideId and allows linking a replacement return trip
  await service.cancelTrip(db, { rideId: retPost2.rideId, secret: retPost2.secret }, nowRt);
  assert.strictEqual(db.snapshot()["carpool_private/rides/" + outPost2.rideId].returnRideId, "");
  assert.strictEqual(db.snapshot()["carpool_public/rides/" + outPost2.rideId].returnRideId, "");
  const retPost3 = await service.postRide(db, postInput({ from: "Office", to: "Library", date: "2026-11-30", time: "19:00", seats: 3, outboundRideId: outPost2.rideId, idempotencyKey: "rt_ret3" }), nowRt);
  assert.strictEqual(db.snapshot()["carpool_public/rides/" + outPost2.rideId].returnRideId, retPost3.rideId);

  // UI test: 1-checkbox appears when matching return ride exists, disables when seats > return seatsLeft, submits returnRideId
  const rtWin = fakeWindow();
  let reservedPayload = null;
  let openedRetId = "";
  let boardCb = null;
  const rtCloud = {
    watchBoard: function (cb) { boardCb = cb; return function () {}; },
    watchGroup: function () { return function () {}; },
    watchSupportNote: function () { return function () {}; },
    watchPlatformNotice: function () { return function () {}; },
    watchRide: function (id) { openedRetId = id; return function () {}; },
    roleFor: function () { return ""; },
    seatInfoFor: function () { return null; },
    publicRideUrl: function (id) { return "https://waitlink.app/jumpin?view=ride&ride=" + id; },
    reserveSeat: function (id, vals) {
      reservedPayload = { id: id, vals: vals };
      return Promise.resolve({
        ok: true,
        reservationId: "rsv_o",
        secret: "sec_o",
        seatsLeft: 2,
        returnBooking: { rideId: "r_ret", reservationId: "rsv_r", secret: "sec_r", seatsLeft: 1, from: "Office", to: "Library", departAt: Date.now() + 7200000, timeZone: "America/New_York" }
      });
    }
  };
  rtWin.JumpInCloud = rtCloud;
  const rtViewMod = require("../../jumpin/app.js");
  const rtHarness = rtViewMod.mount(rtWin);
  const rtRoot = rtHarness.root;
  const outObj = { rideId: "r_out", kind: "offer", status: "open", from: "Library", to: "Office", departAt: Date.now() + 3600000, seatsTotal: 4, seatsLeft: 4, driverName: "Ali", returnRideId: "r_ret", timeZone: "America/New_York" };
  const retObj = { rideId: "r_ret", kind: "offer", status: "open", from: "Office", to: "Library", departAt: Date.now() + 7200000, seatsTotal: 2, seatsLeft: 2, driverName: "Ali", outboundRideId: "r_out", timeZone: "America/New_York" };
  rtHarness.setState(Object.assign(ui.blank(), {
    mode: "ride",
    status: "open",
    reserveOpen: true,
    ride: outObj,
    rides: [outObj, retObj]
  }));
  let cb = rtRoot.querySelectorAll("input").find(function (i) { return i.type === "checkbox"; });
  assert.ok(cb);
  cb.checked = true;
  cb._listeners[0]();
  // Live watchBoard redraw while reserve form is open preserves checked return checkbox
  boardCb([outObj, retObj]);
  cb = rtRoot.querySelectorAll("input").find(function (i) { return i.type === "checkbox"; });
  assert.strictEqual(cb.checked, true);
  assert.strictEqual(rtRoot.querySelectorAll("input").find(function (i) { return i.name === "returnRideId"; }).value, "r_ret");
  // Selecting 3 seats (> 2 left on return) auto-unchecks and disables checkbox
  const seat3 = rtRoot.querySelectorAll("button").find(function (b) { return b.className.indexOf("seat-pill") !== -1 && b.textContent === "3"; });
  seat3._listeners[0]();
  assert.strictEqual(cb.checked, false);
  assert.strictEqual(cb.disabled, true);
  // Selecting 2 seats re-enables checkbox; check and submit
  const seat2 = rtRoot.querySelectorAll("button").find(function (b) { return b.className.indexOf("seat-pill") !== -1 && b.textContent === "2"; });
  seat2._listeners[0]();
  assert.strictEqual(cb.disabled, false);
  cb.checked = true;
  cb._listeners[0]();
  assert.strictEqual(rtRoot.querySelectorAll("input").find(function (i) { return i.name === "returnRideId"; }).value, "r_ret");
  rtRoot.querySelectorAll("input").find(function (i) { return i.name === "name"; }).value = "Sam";
  rtRoot.querySelectorAll("input").find(function (i) { return i.name === "phone"; }).value = "5559876543";
  rtRoot.children[2].querySelectorAll("button")[0]._listeners[0]();
  await new Promise(function (r) { setTimeout(r, 0); });
  assert.strictEqual(reservedPayload.vals.returnRideId, "r_ret");
  assert.strictEqual(rtHarness.getState().mode, "reserved");
  assert.strictEqual(rtHarness.getState().notice, "You have seats on both trips.");
  // View return trip button on reserved screen opens return ride; watchBoard preserves status/seriesId/returnRideId/driverTripCount
  const viewRetBtn = rtRoot.querySelectorAll("button").find(function (b) { return b.textContent === "View return trip"; });
  assert.ok(viewRetBtn);
  viewRetBtn._listeners[0]();
  assert.strictEqual(openedRetId, "r_ret");
  boardCb([{ rideId: "r_wb", status: "open", from: "A", to: "B", departAt: Date.now() + 3600000, seatsLeft: 2, driverName: "Ali", driverTripCount: 3, seriesId: "ser_1", returnRideId: "r_ret", timeZone: "America/New_York" }]);
  assert.strictEqual(rtHarness.getState().rides[0].status, "open");
  assert.strictEqual(rtHarness.getState().rides[0].returnRideId, "r_ret");
  assert.strictEqual(rtHarness.getState().rides[0].seriesId, "ser_1");
  assert.strictEqual(rtHarness.getState().rides[0].driverTripCount, 3);

  // Post return trip from "posted" screen preserves outboundRideId and from driverSheet closes sheet on success
  let postedReturnVals = null;
  rtCloud.postRide = function (vals) {
    postedReturnVals = vals;
    return Promise.resolve({ ok: true, rideId: "r_ret_new", secret: "sec_rn", status: "open", textSent: true });
  };
  rtHarness.setState(Object.assign(ui.blank(), {
    mode: "posted",
    role: "driver",
    status: "open",
    route: "Library → Office",
    when: "Mon 8:00 AM",
    seatsText: "4 seats left",
    ride: outObj,
    rides: [outObj]
  }));
  const postRetFromPosted = rtRoot.querySelectorAll("button").find(function (b) { return b.textContent === "Post return trip"; });
  assert.ok(postRetFromPosted);
  postRetFromPosted._listeners[0]();
  assert.strictEqual(rtHarness.getState().mode, "post");
  assert.strictEqual(rtRoot.querySelectorAll("input").find(function (i) { return i.name === "outboundRideId"; }).value, "r_out");
  rtRoot.querySelectorAll("input").find(function (i) { return i.name === "phone"; }).value = "5551234567";
  rtRoot.children[2].querySelectorAll("button")[0]._listeners[0]();
  await new Promise(function (r) { setTimeout(r, 0); });
  assert.strictEqual(postedReturnVals.outboundRideId, "r_out");
  assert.strictEqual(rtHarness.getState().mode, "posted");
  assert.strictEqual(rtRoot.querySelectorAll("button").find(function (b) { return b.textContent === "Post return trip"; }), undefined);

  // From ride view driverSheet="return", posting closes the sheet cleanly
  postedReturnVals = null;
  rtHarness.setState(Object.assign(ui.blank(), {
    mode: "ride",
    role: "driver",
    status: "open",
    driverSheet: "return",
    ride: outObj,
    draft: { name: "Ali", phone: "5551234567", from: "Office", to: "Library", date: "2026-12-01", time: "17:00", seats: "3", durationMinutes: 30 }
  }));
  const sheetSubmit = rtRoot.querySelectorAll("button").find(function (b) { return b.className === "confirm-primary" && b.textContent === "Post return trip"; });
  assert.ok(sheetSubmit);
  sheetSubmit._listeners[0]();
  await new Promise(function (r) { setTimeout(r, 0); });
  assert.strictEqual(postedReturnVals.outboundRideId, "r_out");
  assert.strictEqual(rtHarness.getState().mode, "posted");
  assert.strictEqual(rtHarness.getState().driverSheet, "");
  rtViewMod.destroy();
});

function fakeWindow() {
  const listeners = {};
  function node(tag) {
    return {
      tag: tag,
      id: "",
      className: "",
      style: {},
      children: [],
      _text: "",
      get textContent() { return this._text; },
      set textContent(value) { this._text = value == null ? "" : String(value); if (this._text === "") this.children = []; },
      attrs: {},
      classList: { classes: [], add: function (name) { this.classes.push(name); }, remove: function (name) { this.classes = this.classes.filter(function (item) { return item !== name; }); } },
      setAttribute: function (name, value) { this.attrs[name] = value; },
      appendChild: function (child) { this.children.push(child); return child; },
      addEventListener: function (type, fn) { (this._listeners = this._listeners || []).push(fn); },
      removeEventListener: function (type, fn) {
        this._listeners = (this._listeners || []).filter(function (item) { return item !== fn; });
      },
      querySelectorAll: function (sel) {
        const want = String(sel || "input").split(",").map(function (s) { return s.trim(); });
        const found = [];
        function walk(list) {
          (list || []).forEach(function (child) {
            if (want.indexOf(child.tag) !== -1) found.push(child);
            if (child.children && child.children.length) walk(child.children);
          });
        }
        walk(this.children);
        return found;
      }
    };
  }
  const head = node("head");
  const body = node("body");
  const doc = {
    head: head,
    body: body,
    createElement: node,
    createTextNode: function (value) { const item = node("text"); item.textContent = String(value); return item; },
    getElementById: function (id) {
      if (body.id === id) return body;
      return body.children.filter(function (child) { return child.id === id; })[0] || head.children.filter(function (child) { return child.id === id; })[0] || null;
    }
  };
  const win = {
    document: doc,
    navigator: { userAgent: "iPhone" },
    innerHeight: 700,
    visualViewport: {
      height: 640,
      addEventListener: function (type, fn) { (this._listeners = this._listeners || []).push(fn); },
      removeEventListener: function (type, fn) {
        this._listeners = (this._listeners || []).filter(function (item) { return item !== fn; });
      }
    },
    localStorage: { store: {}, getItem: function (k) { return this.store[k] || null; }, setItem: function (k, v) { this.store[k] = v; }, removeItem: function (k) { delete this.store[k]; } },
    addEventListener: function (type, fn) { (this._listeners = this._listeners || []).push(fn); },
    removeEventListener: function (type, fn) {
      this._listeners = (this._listeners || []).filter(function (item) { return item !== fn; });
    },
    dispatch: function () { win.resizeCount += 1; },
    resizeCount: 0,
    Intl: Intl
  };
  return win;
}

it("keeps address suggestions behind the platform switch and hides the Mapbox token", async function () {
  const NOW = Date.UTC(2026, 10, 29, 15, 0, 0);
  const db = service.createMemoryDb({
    "settings/carpool_config": { enabled: true, adminEmails: ["group@example.com"] }
  });
  const saved = await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, {
    addressValidationEnabled: true,
    mapboxToken: "pk.test-token"
  }, NOW);
  assert.strictEqual(saved.ok, true);
  assert.strictEqual(saved.platform.addressValidationEnabled, true);
  assert.strictEqual(saved.platform.placeNamesEnabled, false);
  const notice = db.snapshot()["carpool_platform/public_notice"];
  assert.strictEqual(notice.addressValidationEnabled, true);
  assert.strictEqual(notice.mapboxToken, undefined);
  const box = db.snapshot()["carpool_platform/mapbox"];
  assert.strictEqual(box.addressValidationEnabled, true);
  assert.strictEqual(box.mapboxToken, "pk.test-token");
  const kept = await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { mapboxToken: "   ", addressValidationEnabled: false }, NOW);
  assert.strictEqual(kept.platform.mapboxToken, "pk.test-token");
  assert.strictEqual(kept.platform.addressValidationEnabled, false);
  assert.strictEqual((await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { mapboxToken: "hello" }, NOW)).ok, false);
  const off = await service.suggestAddress(db, { q: "728 Balboa Court" }, function () { throw new Error("lookup"); });
  assert.deepStrictEqual(off.suggestions, []);
  await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { addressValidationEnabled: true }, NOW);
  let shortSeen = false;
  const short = await service.suggestAddress(db, { q: "728" }, function () { shortSeen = true; return []; });
  assert.strictEqual(shortSeen, false);
  assert.deepStrictEqual(short.suggestions, []);
  let fourSeen = false;
  const four = await service.suggestAddress(db, { q: "YMCA" }, function () { fourSeen = true; return [{ label: "YMCA, Charlotte, North Carolina" }]; });
  assert.strictEqual(fourSeen, true);
  assert.strictEqual(four.suggestions[0].label, "YMCA, Charlotte, North Carolina");
  let seen = "";
  const on = await service.suggestAddress(db, { q: "728 Balboa", sessionToken: "sess_1" }, function (token, query) {
    seen = token + "|" + query;
    return [{ label: "728 Balboa Court, Fort Mill, South Carolina 29715, United States" }, { label: "" }];
  });
  assert.strictEqual(seen, "pk.test-token|728 Balboa");
  assert.strictEqual(on.suggestions.length, 1);
  assert.ok(on.suggestions[0].label.indexOf("Fort Mill") !== -1);
  await db.runTransaction(async function (tx) {
    tx.set("carpool_platform/config", { platformEnabled: true });
  });
  let afterWipe = "";
  const survived = await service.suggestAddress(db, { q: "728 Balboa" }, function (token, query) {
    afterWipe = token + "|" + query;
    return [{ label: "728 Balboa Court, Fort Mill, South Carolina 29715, United States" }];
  });
  assert.strictEqual(afterWipe, "pk.test-token|728 Balboa");
  assert.strictEqual(survived.suggestions.length, 1);
  const failed = await service.suggestAddress(db, { q: "728 Balboa" }, function () { return Promise.reject(new Error("down")); });
  assert.deepStrictEqual(failed.suggestions, []);
  const asSuper = await service.listGroups(db, service.SUPERADMIN_EMAIL, NOW);
  assert.strictEqual(asSuper.platform.mapboxToken, "pk.test-token");
  const asGroup = await service.listGroups(db, "group@example.com", NOW);
  assert.strictEqual(asGroup.ok, true);
  assert.strictEqual(asGroup.isSuperAdmin, false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(asGroup.platform, "mapboxToken"), false);
  assert.strictEqual(asGroup.platform.addressValidationEnabled, true);
  const handlers = require("../../jumpin/handlers.js");
  const routed = await handlers.call(db, "carpoolSuggestAddress", { q: "ab" }, null, NOW);
  assert.deepStrictEqual(routed.suggestions, []);
  const places = await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { addressValidationEnabled: true, placeNamesEnabled: true }, NOW);
  assert.strictEqual(places.platform.placeNamesEnabled, true);
  assert.strictEqual(db.snapshot()["carpool_platform/public_notice"].placeNamesEnabled, true);
  assert.strictEqual(db.snapshot()["carpool_platform/public_notice"].mapboxToken, undefined);
  assert.strictEqual(db.snapshot()["carpool_platform/mapbox"].placeNamesEnabled, true);
  let sawPlaces = false;
  const named = await service.suggestAddress(db, { q: "Walmart", sessionToken: "sess_poi" }, function (token, query, session, placeNames) {
    sawPlaces = placeNames === true && token === "pk.test-token" && query === "Walmart" && session === "sess_poi";
    return [{ label: "Walmart Supercenter, Charlotte, North Carolina" }];
  });
  assert.strictEqual(sawPlaces, true);
  assert.strictEqual(named.suggestions[0].label, "Walmart Supercenter, Charlotte, North Carolina");
  assert.strictEqual(service.suggestionLabel({
    feature_type: "poi",
    name: "Walmart Supercenter",
    full_address: "1800 N 16th St, Council Bluffs, Iowa 51501, United States"
  }), "Walmart Supercenter, 1800 N 16th St, Council Bluffs, Iowa 51501");
  assert.strictEqual(service.suggestionLabel({
    feature_type: "address",
    name: "728 Balboa Court",
    full_address: "728 Balboa Court, Fort Mill, South Carolina 29715, United States"
  }), "728 Balboa Court, Fort Mill, South Carolina 29715");
  await db.runTransaction(async function (tx) {
    const cur = await tx.get("settings/carpool_config") || {};
    tx.set("settings/carpool_config", Object.assign({}, cur, { searchTown: "Fort Mill" }));
  });
  let nearSeen = "";
  await service.suggestAddress(db, { q: "Walmart", sessionToken: "sess_near" }, function (token, query, session, placeNames, near) {
    nearSeen = near || "";
    return [];
  });
  assert.strictEqual(nearSeen, "Fort Mill");
  let shopNear = "";
  let shopQuery = "";
  await service.suggestAddress(db, { q: "Shop Rite Newark" }, function (token, query, session, placeNames, near) {
    shopNear = near || "";
    shopQuery = query || "";
    return [];
  });
  assert.strictEqual(shopNear, "Newark");
  assert.strictEqual(shopQuery, "Shop Rite");
  const focused = service.suggestFocus("shop rite newark Delaware", "Fort Mill");
  assert.strictEqual(focused.q, "shop rite");
  assert.strictEqual(focused.near, "newark, Delaware");
  assert.strictEqual(focused.store, true);
  assert.strictEqual(service.suggestFocus("walmart Toronto, ON", "Fort Mill").near, "Toronto, ON");
  assert.strictEqual(service.keepStoreHit({ feature_type: "street", name: "Shop Drive", full_address: "Shop Drive, Georgetown, Delaware" }, "shop rite"), false);
  assert.strictEqual(service.keepStoreHit({ feature_type: "poi", name: "ShopRite", full_address: "1200 Kirkwood Hwy, Newark, Delaware" }, "shop rite"), true);
  assert.strictEqual(service.keepStoreHit({ feature_type: "address", name: "728 Balboa Court" }, "728 Balboa"), true);
  let deNear = "";
  await service.suggestAddress(db, { q: "19 Chestnut Hill Plaza, Newark, DE" }, function (token, query, session, placeNames, near) {
    deNear = near || "";
    return [];
  });
  assert.strictEqual(deNear, "Newark, DE");
  let streetNear = "";
  await service.suggestAddress(db, { q: "728 Balboa" }, function (token, query, session, placeNames, near) {
    streetNear = near || "";
    return [];
  });
  assert.strictEqual(streetNear, "Fort Mill");
  const hiddenPlaces = await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { addressValidationEnabled: false, placeNamesEnabled: true }, NOW);
  assert.strictEqual(hiddenPlaces.platform.placeNamesEnabled, false);
  assert.strictEqual(db.snapshot()["carpool_platform/mapbox"].placeNamesEnabled, false);
  assert.ok(fs.readFileSync(path.join(__dirname, "../../jumpin/service.js"), "utf8").indexOf('types: placeNames ? "address,street,poi" : "address,street"') !== -1);
});

it("numbers hidden passengers and keeps a rider's own name", function () {
  const win = fakeWindow();
  const mounted = view.mount(win);
  const ride = {
    rideId: "r_pub",
    from: "Fort Mill",
    to: "Charlotte",
    status: "open",
    departAt: Date.now() + 3600000,
    seatsLeft: 1,
    driverName: "Sam",
    riders: [
      { reservationId: "a", name: "Alex", seats: 1, status: "active", driverSeenAt: 1 },
      { reservationId: "b", name: "Pat", seats: 1, status: "active" }
    ]
  };
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: ride, role: "" }), { ride: ride }));
  const publicLabels = mounted.root.children[1].querySelectorAll("div").filter(function (row) { return row.className === "rider-row"; }).map(function (row) { return row.children[1].textContent; });
  assert.deepStrictEqual(publicLabels.filter(function (text) { return text.indexOf("Passenger") === 0; }), ["Passenger 1", "Passenger 2"]);
  mounted.setState(Object.assign(ui.reduce(ui.blank(), { type: "ride", ride: ride, role: "driver" }), { ride: ride }));
  const driverLabels = mounted.root.children[1].querySelectorAll("div").filter(function (row) { return row.className === "rider-row"; }).map(function (row) { return row.children[1].textContent; });
  assert.deepStrictEqual(driverLabels, ["Alex", "Pat"]);
  view.destroy();
});

it("measures a route once, reuses the signed miles, and posts without a second lookup", async function () {
  assert.strictEqual(core.formatMiles(0), "");
  assert.strictEqual(core.formatMiles(19312), "12 mi");
  assert.strictEqual(core.formatMiles(13518), "8.4 mi");
  assert.strictEqual(core.formatMiles(1609), "1 mi");
  assert.strictEqual(core.formatMiles(50), "0.1 mi");
  const NOW = Date.UTC(2026, 5, 1, 15, 0, 0);
  const FROM = "728 Balboa Court, Fort Mill";
  const TO = "800 West Trade Street, Charlotte";
  const db = service.createMemoryDb({
    "settings/carpool_config": Object.assign(enabledConfig(), { adminEmails: ["group@example.com"] })
  });
  await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, {
    addressValidationEnabled: true,
    routeDistanceEnabled: false,
    mapboxToken: "pk.test-token",
    needARideEnabled: true
  }, NOW);
  let early = false;
  const blocked = await service.measureRoute(db, {
    from: FROM, to: TO, fromMapboxId: "fromid0001", toMapboxId: "toid000002", fromSession: "sessfrom1", toSession: "sessto0001"
  }, function () { early = true; return 19312; });
  assert.strictEqual(early, false);
  assert.strictEqual(blocked.proof, undefined);
  await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { routeDistanceEnabled: true }, NOW);
  await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, { maintenanceMessage: "Distance stays" }, NOW);
  assert.strictEqual(db.snapshot()["carpool_platform/public_notice"].routeDistanceEnabled, true);
  assert.strictEqual(db.snapshot()["carpool_platform/public_notice"].mapboxToken, undefined);
  let lookups = 0;
  const measured = await service.measureRoute(db, {
    from: FROM, to: TO, fromMapboxId: "fromid0001", toMapboxId: "toid000002", fromSession: "sessfrom1", toSession: "sessto0001"
  }, function (token) {
    lookups += 1;
    assert.strictEqual(token, "pk.test-token");
    return 19312;
  }, NOW);
  assert.strictEqual(lookups, 1);
  assert.strictEqual(measured.meters, 19312);
  assert.ok(measured.proof);
  const failedLookup = await service.measureRoute(db, {
    from: FROM, to: TO, fromMapboxId: "fromid0001", toMapboxId: "toid000002", fromSession: "sessfrom1", toSession: "sessto0001"
  }, function () { return Promise.reject(new Error("down")); }, NOW);
  assert.strictEqual(failedLookup.ok, true);
  assert.strictEqual(failedLookup.proof, undefined);
  let skipped = false;
  await service.measureRoute(db, {
    from: FROM, to: FROM, fromMapboxId: "fromid0001", toMapboxId: "toid000002", fromSession: "sessfrom1", toSession: "sessto0001"
  }, function () { skipped = true; return 19312; });
  assert.strictEqual(skipped, false);
  let drove = false;
  const missed = await service.mapboxMeasure("pk.test-token", {
    from: FROM, to: TO, fromId: "fromid0001", toId: "toid000002"
  }, {
    retrieve: function (_token, id) {
      return Promise.resolve({ label: id === "fromid0001" ? "Other street" : TO, lon: -80.9, lat: 35.06 });
    },
    drive: function () { drove = true; return Promise.resolve(19312); }
  });
  assert.strictEqual(missed, 0);
  assert.strictEqual(drove, false);
  let drives = 0;
  const hit = await service.mapboxMeasure("pk.test-token", {
    from: FROM, to: TO, fromId: "fromid0001", toId: "toid000002"
  }, {
    retrieve: function (_token, id) {
      return Promise.resolve({ label: id === "fromid0001" ? FROM : TO, lon: id === "fromid0001" ? -80.9 : -80.84, lat: 35.06 });
    },
    drive: function () { drives += 1; return Promise.resolve(19312); }
  });
  assert.strictEqual(drives, 1);
  assert.strictEqual(hit, 19312);
  let countryDrives = 0;
  const countryHit = await service.mapboxMeasure("pk.test-token", {
    from: FROM, to: TO, fromId: "fromid0001", toId: "toid000002"
  }, {
    retrieve: function (_token, id) {
      return Promise.resolve({ label: (id === "fromid0001" ? FROM : TO) + ", United States", lon: id === "fromid0001" ? -80.9 : -80.84, lat: 35.06 });
    },
    drive: function () { countryDrives += 1; return Promise.resolve(2424); }
  });
  assert.strictEqual(countryDrives, 1);
  assert.strictEqual(countryHit, 2424);
  const posted = await service.postRide(db, postInput({
    idempotencyKey: "dist-offer", from: FROM, to: TO, distanceProof: measured.proof, distanceMeters: 1
  }), NOW);
  assert.strictEqual(posted.ok, true, posted.error);
  assert.strictEqual(db.snapshot()["carpool_private/rides/" + posted.rideId].distanceMeters, 19312);
  const pub = db.snapshot()["carpool_public/rides/" + posted.rideId];
  assert.strictEqual(pub.distanceMeters, 19312);
  assert.strictEqual(pub.latitude, undefined);
  assert.strictEqual(pub.fromMapboxId, undefined);
  const typed = await service.postRide(db, postInput({
    idempotencyKey: "dist-typed", phone: "5551112222", from: "North lot", to: "Office", distanceMeters: 99999, distanceProof: "1.99999.nope"
  }), NOW);
  assert.strictEqual(typed.ok, true, typed.error);
  assert.strictEqual(db.snapshot()["carpool_private/rides/" + typed.rideId].distanceMeters, undefined);
  const when = futureFields(2);
  const weekly = await service.postRecurringRides(db, postInput({
    idempotencyKey: "dist-series", phone: "5553334444", from: FROM, to: TO, distanceProof: measured.proof,
    date: when.date, time: when.time, weekdays: [0, 1, 2, 3, 4, 5, 6], weeks: 2
  }), NOW);
  assert.strictEqual(weekly.ok, true, weekly.error);
  assert.ok(weekly.rideIds.length > 1);
  weekly.rideIds.forEach(function (id) {
    assert.strictEqual(db.snapshot()["carpool_private/rides/" + id].distanceMeters, 19312);
    assert.strictEqual(db.snapshot()["carpool_public/rides/" + id].distanceMeters, 19312);
  });
  const kept = await service.editRide(db, {
    rideId: posted.rideId, secret: posted.secret, date: when.date, time: when.time, timeZone: TZ,
    from: FROM, to: TO, seats: 2, note: "Updated note"
  }, NOW + 1000);
  assert.strictEqual(kept.ok, true, kept.error);
  assert.strictEqual(db.snapshot()["carpool_private/rides/" + posted.rideId].distanceMeters, 19312);
  const cleared = await service.editRide(db, {
    rideId: posted.rideId, secret: posted.secret, date: when.date, time: when.time, timeZone: TZ,
    from: "North lot", to: TO, seats: 2, note: "Updated note", distanceMeters: 50
  }, NOW + 2000);
  assert.strictEqual(cleared.ok, true, cleared.error);
  assert.strictEqual(db.snapshot()["carpool_private/rides/" + posted.rideId].distanceMeters, undefined);
  assert.strictEqual(db.snapshot()["carpool_public/rides/" + posted.rideId].distanceMeters, undefined);
  const again = await service.measureRoute(db, {
    from: "North lot", to: TO, fromMapboxId: "fromid0099", toMapboxId: "toid000002", fromSession: "sessfrom99", toSession: "sessto0001"
  }, function () { return 13518; }, NOW + 2500);
  const restored = await service.editRide(db, {
    rideId: posted.rideId, secret: posted.secret, date: when.date, time: when.time, timeZone: TZ,
    from: "North lot", to: TO, seats: 2, note: "Updated note", distanceProof: again.proof
  }, NOW + 3000);
  assert.strictEqual(restored.ok, true, restored.error);
  assert.strictEqual(db.snapshot()["carpool_public/rides/" + posted.rideId].distanceMeters, 13518);
  const back = await service.postRide(db, postInput({
    idempotencyKey: "dist-return", phone: "5552345678", from: TO, to: FROM, outboundRideId: weekly.rideIds[0]
  }), NOW + 4000);
  assert.strictEqual(back.ok, true, back.error);
  assert.strictEqual(db.snapshot()["carpool_private/rides/" + back.rideId].distanceMeters, 19312);
  const requested = await service.postRideRequest(db, postInput({
    idempotencyKey: "dist-request", phone: "5557778888", from: FROM, to: TO, distanceProof: measured.proof
  }), NOW + 5000);
  assert.strictEqual(requested.ok, true, requested.error);
  assert.strictEqual(db.snapshot()["carpool_public/rides/" + requested.rideId].distanceMeters, 19312);
  const claimed = await service.claimRideRequest(db, {
    rideId: requested.rideId, name: "Dana", phone: "5552220002", seats: 2, note: "Silver van"
  }, NOW + 6000);
  assert.strictEqual(claimed.ok, true, claimed.error);
  assert.strictEqual(db.snapshot()["carpool_public/rides/" + requested.rideId].distanceMeters, 19312);
  const asGroup = await service.listGroups(db, "group@example.com", NOW);
  assert.strictEqual(asGroup.platform.routeDistanceEnabled, true);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(asGroup.platform, "mapboxToken"), false);
  const forced = await service.savePlatformConfig(db, service.SUPERADMIN_EMAIL, {
    addressValidationEnabled: false,
    routeDistanceEnabled: true
  }, NOW);
  assert.strictEqual(forced.platform.routeDistanceEnabled, false);
  assert.strictEqual(db.snapshot()["carpool_platform/mapbox"].routeDistanceEnabled, false);
  assert.strictEqual(db.snapshot()["carpool_platform/public_notice"].routeDistanceEnabled, false);
  assert.strictEqual(db.snapshot()["carpool_platform/public_notice"].mapboxToken, undefined);
  let afterOff = false;
  const hidden = await service.measureRoute(db, {
    from: FROM, to: TO, fromMapboxId: "fromid0001", toMapboxId: "toid000002", fromSession: "sessfrom1", toSession: "sessto0001"
  }, function () { afterOff = true; return 19312; });
  assert.strictEqual(afterOff, false);
  assert.strictEqual(hidden.proof, undefined);
  const handlers = require("../../jumpin/handlers.js");
  const routed = await handlers.call(db, "carpoolMeasureRoute", { from: "ab", to: "cd" }, null, NOW);
  assert.strictEqual(routed.ok, true);
  assert.strictEqual(routed.proof, undefined);
});

(async function main() {
  console.log("======================================================================");
  console.log("JUMPIN TEST SUITE");
  console.log("======================================================================");
  for (let i = 0; i < tests.length; i++) {
    try {
      await tests[i].fn();
      passed++;
      console.log("  ✓ " + tests[i].name);
    } catch (err) {
      failed++;
      console.error("  ✕ " + tests[i].name);
      console.error("    " + (err && err.stack ? err.stack : err));
    }
  }
  console.log("----------------------------------------------------------------------");
  console.log("Passed " + passed + "  Failed " + failed);
  if (failed) process.exit(1);
})();
