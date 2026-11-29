# JumpIn — Complete Role Operations Reference

This document lists every operation each role can perform in **JumpIn**, organized by **UI Screens** and **SMS Links**, along with the corresponding UI entry points and Cloud Functions (`carpool*`).

---

## 1. Driver

### From UI Screens (`/jumpin`)
| Area | Operation | Details | Backing Call / Action |
|---|---|---|---|
| **Board** | Browse & filter rides | View open/pending rides grouped by **Today / Tomorrow / Upcoming**, search by route/name/note, filter by time/seats, view **My Rides**, and open **Invite QR / Share**. | `watchBoard` |
| **Post a Ride** | Post a one-time ride | Enter `From`, `To` (with `⇅ Swap` and recent route chips), `Date`, `Time` (or `Today/Tomorrow/In 30m/1h/2h` chips), `Seats`, `Name`, `Phone`, optional `Duration`, `Ride cost per seat`, `Car / Color`, and `Pickup note`. | `carpoolPostRide` |
| **Post a Ride** | Post weekly recurring rides | Select **Weekly**, pick weekdays, choose `2–4` weeks, and tap individual dates to skip. | `carpoolPostRecurringRides` |
| **Post a Ride** | Claim a rider request (`🚗 I can drive`) | Offer to drive an open `"Need a ride"` request by providing name, phone, total car seats, duration, car/color, pickup note, and cost. | `carpoolClaimRideRequest` |
| **Return Trip** | Post a linked return trip | Triggered from the `"✓ Trip posted"` confirmation screen (**Post return trip**) or **Trip Details → Manage → ↩️ Post return trip**. Swaps `From`/`To`, pre-fills seats/vehicle/note/cost, and links `outboundRideId` ↔ `returnRideId`. | `carpoolPostRide` (`outboundRideId`) |
| **Trip Details** | Copy / Share public ride link | Copy or share the ride URL via `navigator.share` or clipboard. | `publicRideUrl` |
| **Trip Details** | Edit trip | Update `From`, `To`, `Date`, `Time`, `Duration`, `Seats` (enforcing booked seat floor), `Car / Color`, `Pickup note`, and `Ride cost`. Notifies active riders via SMS when key fields change. | `carpoolEditRide` |
| **Trip Details** | Manage passengers — Add rider | Manually add a passenger (`Confirm passenger`) with rider name, phone, seats, and optional dropoff. | `carpoolReserveSeat` (`driverAck: true`) |
| **Trip Details** | Manage passengers — Update or remove rider | Reduce/update a rider's seat count or remove a rider (`0` seats). | `carpoolRemoveRider` |
| **Trip Details** | Manage passengers — Acknowledge rider | Mark a rider as seen/acknowledged. | `carpoolAckRider` |
| **Trip Details** | Trip chat | Post messages to the trip feed; notifies active riders via SMS. | `carpoolPostMessage` |
| **Trip Details** | Complete trip (`✓ Complete trip`) | Mark a departed trip with active riders as completed, incrementing `completedTrips` and sending thank-you SMS messages. | `carpoolCompleteTrip` |
| **Trip Details** | Cancel single trip (`✕ Cancel trip`) | Cancel an open/pending trip, releasing all riders with SMS alerts and clearing `returnRideId` on the outbound trip if applicable. | `carpoolCancelTrip` |
| **Trip Details** | Cancel recurring series (`✕ Cancel all upcoming in series`) | Cancel all upcoming rides in a recurring series and notify affected riders. | `carpoolCancelSeries` |
| **Recovery** | Recover manage link (`Manage my trip`) | Request a fresh driver manage link via SMS using phone number. | `carpoolSendManageLink` |

### From SMS Links
| SMS Trigger | URL Format | What It Opens / Unlocks |
|---|---|---|
| **Trip posted / pending / claimed / recurring / recovery** | `?view=trip&ride=<rideId>&k=<secret>` | Opens **Trip Details** in **Driver** mode (`role = "driver"`), unlocking Edit, Manage passengers, Post return trip, Chat, Complete trip, Cancel trip, and Cancel series without login. |
| **Rider updated seats** | `?view=ride&ride=<rideId>` | Opens the public ride page to view updated seat availability (or use `Manage my trip` if on another device). |
| **Group approved** | `?g=<groupId>` | Opens the group's JumpIn board. |

---

## 2. Rider

### From UI Screens (`/jumpin`)
| Area | Operation | Details | Backing Call / Action |
|---|---|---|---|
| **Board** | Browse, filter & share | Browse Today / Tomorrow / Upcoming rides, search/filter, view **My Rides**, share a ride link, or open **Invite QR**. | `watchBoard` |
| **Reserve** | Reserve a seat (`Reserve a seat`) | Book `1+` seats on an open ride (`Name`, `Phone`, `Seats`, optional `Dropoff`). | `carpoolReserveSeat` |
| **Reserve** | 1-Checkbox Round-Trip Reserve | When a linked return trip (`returnRideId`) exists with enough seats, check **Also reserve return trip** (`Confirm both trips`) to atomically reserve outbound + return seats. | `carpoolReserveSeat` (`returnRideId`) |
| **Confirmed** | View return trip | On the `"✓ Seat confirmed"` screen after a round-trip booking, jump straight to the return trip. | `watchRide` |
| **Waitlist** | Join waitlist (`Notify me if a seat opens`) | When a ride has `0` seats left, submit phone number to receive an SMS if seats open. | `carpoolJoinWaitlist` |
| **Need a Ride** | Post a ride request (`I need a ride`) | When enabled by platform settings, request a ride (`From`, `To`, `Date`, `Time`, `Seats needed`, `Name`, `Phone`, optional `Offer cost`, `Note`). | `carpoolPostRideRequest` |
| **Need a Ride** | Cancel ride request (`Cancel request`) | Cancel an open ride request. | `carpoolCancelRideRequest` |
| **Trip Details** | Update seats (`Update seats`) | Change reserved seat count up or down on an open trip. | `carpoolUpdateSeat` |
| **Trip Details** | Cancel seat (`Cancel my seat`) | Cancel reservation, freeing seats and triggering waitlist SMS notifications. | `carpoolCancelSeat` |
| **Trip Details** | Trip chat | Post messages to the driver and fellow riders on the trip. | `carpoolPostMessage` |
| **Recovery** | Recover manage link (`Manage my seat`) | Request a fresh seat/request manage link via SMS using phone number. | `carpoolSendManageLink` |

### From SMS Links
| SMS Trigger | URL Format | What It Opens / Unlocks |
|---|---|---|
| **Seat confirmed / updated / request posted / recovery** | `?view=seat&r=<reservationId>&k=<secret>&ride=<rideId>` | Opens **Trip Details** in **Rider** (or **Requester**) mode, unlocking Update seats, Cancel my seat / Cancel request, and Trip chat. |
| **Return trip seat confirmed** | `?view=seat&r=<returnResId>&k=<returnSecret>&ride=<returnRideId>` | Opens the return trip directly in **Rider** mode. |
| **Seat open (waitlist) / Driver claimed request / Trip edited / Rider updated or removed** | `?view=ride&ride=<rideId>` | Opens the public ride page to reserve an open seat or view the updated trip/driver details. |
| **Group approved** | `?g=<groupId>` | Opens the group's JumpIn board. |

---

## 3. Group Admin

### From UI Screens (`/jumpin-admin.html`)
*(Scoped to the group(s) administered by the signed-in Group Admin.)*

| Area | Operation | Details | Backing Call |
|---|---|---|---|
| **Rides / Pending** | List & inspect rides | View pending, open, and recent rides/requests in the group. | `carpoolListPending` |
| **Rides / Pending** | Approve or reject ride/request | Approve a pending ride/request onto the board or reject it (notifies owner via SMS). | `carpoolReviewRide` |
| **Rides / Pending** | Cancel any ride/request | Admin-cancel an active ride or request and notify driver/requester and riders via SMS. | `carpoolAdminCancelTrip` |
| **Settings** | Pause / resume posting | Toggle whether new rides can be posted in the group. | `carpoolAdminSetPosting` |
| **Settings** | Manage approved members | Toggle **Members-Only** mode, add/remove/import approved member phone numbers, and search members. | `carpoolAdminSetMembers`, `carpoolAdminSearchMembers` |
| **Settings** | Save group configuration | Configure approval mode, daily SMS cap, max seats per ride, booking horizon days, support note, and contact email/phone. | `carpoolAdminSaveConfig` |
| **Broadcast** | Send group SMS broadcast | Send an announcement SMS to group drivers, riders, or all audience members. | `carpoolAdminBroadcast` |
| **Purge** | Purge old rides | Clean up old, cancelled, or completed rides from the group. | `carpoolAdminPurge` |
| **Groups** | Request / create a new group | Submit a new neighborhood group request (triggers Platform Admin SMS alert). | `carpoolCreateGroup` |

### From SMS Links
| SMS Trigger | URL Format | What It Opens / Unlocks |
|---|---|---|
| **Group approved** | `https://waitlink.app/jumpin?g=<groupId>` | Opens the newly approved group's live JumpIn board ready to share with neighbors. |

---

## 4. Platform Admin (`SUPERADMIN_EMAIL`)

### From UI Screens (`/jumpin-admin.html`)
The Platform Admin can perform **all Group Admin operations** on any group, **plus** global platform controls:

| Area | Operation | Details | Backing Call |
|---|---|---|---|
| **Groups** | List all groups | View all neighborhood groups across the platform (pending, active, suspended). | `carpoolListGroups` |
| **Groups** | Review & manage groups | Approve, reject, suspend, or reopen any neighborhood group (sends approval SMS to group organizer). | `carpoolReviewGroup` |
| **Platform** | Save platform-wide config | Manage global **Platform Enabled / Maintenance mode** + maintenance message, **iOS Theme** flag, **Need a Ride** feature flag, global **SMS Kill Switch / Platform Daily SMS Cap**, and Platform Admin notification phone. | `carpoolAdminSavePlatformConfig` |

### From SMS Links
| SMS Trigger | URL Format | What It Opens / Unlocks |
|---|---|---|
| **New group request** | `https://waitlink.app/jumpin-admin.html?tab=groups` | Sent to `platformAdminPhone` whenever a new group request is submitted, opening the **Groups** review tab directly. |

---

## 5. Line-by-Line Code Verification (Driver & Rider)

### Driver Operations — Line-by-Line Verification

| Operation | UI / Entry Point | Cloud / Service Backing |
|---|---|---|
| **Browse & filter board** | `watchBoard` listener updates `state.rides` (`jumpin/app.js` L3367–L3375) and filters `status == "open"` + `departAt > now` (`jumpin/cloud.js` L186–L194). | Live Firestore `onSnapshot` |
| **Post one-time ride** | `mode === "post"` submits `cloud.postRide(values)` (`jumpin/app.js` L3100–L3121) with `idempotencyKey` and saves trip secret (`jumpin/cloud.js` L286–L294). | `carpoolPostRide` (`functions/carpool.js` L106) |
| **Post weekly recurring rides** | `repeatMode === "weekly"` submits `cloud.postRecurringRides(...)` (`jumpin/app.js` L3102) and saves secrets for all `rideIds` (`jumpin/cloud.js` L295–L303). | `carpoolPostRecurringRides` (`functions/carpool.js` L107) |
| **Claim a rider request (`🚗 I can drive`)** | `claimRequestSheet` (`jumpin/app.js` L1354–L1400) calls `cloud.claimRideRequest` (`jumpin/cloud.js` L313–L321). | `carpoolClaimRideRequest` (`functions/carpool.js` L110) |
| **Post return trip** | Both `posted` screen (`jumpin/app.js` L2980–L2983) and `manageTripSheet` (`jumpin/app.js` L964–L969) call `startReturnTrip` (`jumpin/app.js` L3659–L3685), passing `outboundRideId` to `cloud.postRide` (`jumpin/app.js` L1209, L2630–L2636). | `carpoolPostRide` linking `outboundRideId` ↔ `returnRideId` (`jumpin/service.js` L373–L384) |
| **Edit trip** | `editSheet` (`jumpin/app.js` L807) calls `cloud.editRide` (`jumpin/cloud.js` L367). | `carpoolEditRide` (`functions/carpool.js` L118) |
| **Manage passengers (Add / Adjust / Remove / Ack)** | `managePassengersSheet` (`jumpin/app.js` L1010–L1144) calls `cloud.reserveSeat(..., { skipSaveSeat: true })` (L1073), `confirmSheet` `remove-rider` (L761–L762), and `ackRider` (L1122–L1123, L1698). | `carpoolReserveSeat`, `carpoolRemoveRider`, `carpoolAckRider` (`functions/carpool.js` L112–L120) |
| **Trip chat** | `sendMessage` (`jumpin/app.js` L2131–L2153) passes `cloud.tripSecret` to `cloud.postMessage`. | `carpoolPostMessage` (`functions/carpool.js` L122) |
| **Complete trip** | `confirmSheet` (`complete-trip`, `jumpin/app.js` L759–L760) calls `cloud.completeTrip`. | `carpoolCompleteTrip` (`functions/carpool.js` L119) |
| **Cancel trip / Cancel series** | `confirmSheet` (`cancel-trip`, `jumpin/app.js` L763) calls `cloud.cancelTrip`; `manageTripSheet` calls `cloud.cancelSeries` (`jumpin/app.js` L976–L985). | `carpoolCancelTrip`, `carpoolCancelSeries` (`functions/carpool.js` L108–L117); clears `outRide.returnRideId` (`jumpin/service.js` L1119–L1130) |
| **Recover manage link (`Manage my trip`)** | `Text me a link` handler (`jumpin/app.js` L3194–L3214) calls `cloud.sendManageLink(..., "driver")`. | `carpoolSendManageLink` (`functions/carpool.js` L121) |
| **SMS links (`?view=trip&ride=...&k=...`, `?view=ride&ride=...`)** | `connectCloud` saves `k` via `cloud.saveTrip(rideId, secret)` and strips `k` from the URL (`jumpin/app.js` L3397–L3405); `manageUrl` generates exact links (`jumpin/service.js` L1309–L1314). | Direct driver role unlock via `cloud.roleFor(ride)` (`jumpin/app.js` L563) |

### Rider Operations — Line-by-Line Verification

| Operation | UI / Entry Point | Cloud / Service Backing |
|---|---|---|
| **Reserve seat & 1-checkbox round-trip** | `Confirm seat` / `Confirm both trips` (`jumpin/app.js` L3143–L3193) calls `cloud.reserveSeat` (`jumpin/cloud.js` L325–L345), saving both outbound & `returnBooking` secrets. | `carpoolReserveSeat` (`functions/carpool.js` L112) |
| **View return trip** | On `mode === "reserved"`, `View return trip` calls `watchRide` for `returnBooking.rideId` (covered in `tests/jumpin/test_jumpin.js` L2818–L2821). | `watchRide` (`jumpin/cloud.js` L202–L208) |
| **Join waitlist** | `waitlistSheet` (`jumpin/app.js` L1235–L1301) calls `cloud.joinWaitlist`. | `carpoolJoinWaitlist` (`functions/carpool.js` L115) |
| **Need a Ride (Post / Cancel request)** | `Post ride request` (`jumpin/app.js` L3100–L3101) calls `cloud.postRideRequest` (`jumpin/cloud.js` L304–L312); cancel calls `cloud.cancelRideRequest` (`jumpin/app.js` L1721–L1725). | `carpoolPostRideRequest`, `carpoolCancelRideRequest` (`functions/carpool.js` L109–L111) |
| **Update seats (`Update seats`)** | Seat pills + `Update seats` (`jumpin/app.js` L2050–L2082) call `cloud.updateSeat`. | `carpoolUpdateSeat` (`functions/carpool.js` L113) |
| **Cancel seat (`Cancel my seat`)** | `Cancel my seat` (`jumpin/app.js` L2083–L2085) opens `confirmSheet` → `cloud.cancelSeat` (`jumpin/app.js` L763). | `carpoolCancelSeat` (`functions/carpool.js` L114) |
| **Trip chat** | `sendMessage` (`jumpin/app.js` L2138–L2142) passes `cloud.seatSecretFor(state.ride)` to `cloud.postMessage`. | `carpoolPostMessage` (`functions/carpool.js` L122) |
| **Recover manage link (`Manage my seat`)** | `Text me a link` (`jumpin/app.js` L3205) calls `cloud.sendManageLink(..., "rider")`. | `carpoolSendManageLink` (`functions/carpool.js` L121) |
| **SMS links (`?view=seat&r=...&k=...&ride=...`, `?view=ride&ride=...`)** | `connectCloud` saves seat secret via `cloud.saveSeat(params.get("r"), secret)` and strips `k` (`jumpin/app.js` L3402–L3405); `manageUrl` builds exact links (`jumpin/service.js` L1309–L1314). | Direct rider/requester role unlock via `cloud.roleFor(ride)` |
