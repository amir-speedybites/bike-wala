#!/usr/bin/env bash
# Bike Wala standalone — end-to-end /actions test (PGlite, OWNER_PIN=1234).
# Usage: bash tools/e2e-test.sh [base_url]  (default http://localhost:3100)
#
# Server pehle se chalna chahiye (fresh PGlite DB — IDs 1 se shuru hote
# hain):
#   cd deploy && PG_LITE=1 OWNER_PIN=1234 bun run server/server.ts
# geo.search / geo.route live OpenStreetMap (Nominatim/OSRM) ko call
# karte hain — internet zaroori hai; fail hon to fallback (haversine /
# khaali results) aata hai, test usi hisaab se likha hai.
set -u
BASE="${1:-http://localhost:3100}"
JAR=/tmp/bw-cookies.txt
: > "$JAR"
PASS=0; FAIL=0
call() { # call <label> <action> <json-args> [expect-substring] [cookie-jar-flag]
  local label="$1" action="$2" args="$3" expect="${4:-}" jar="${5:-}"
  local out
  if [ "$jar" = "jar" ]; then
    out=$(curl -s -b "$JAR" -c "$JAR" -X POST "$BASE/actions" -H 'content-type: application/json' -d "{\"action\":\"$action\",\"args\":$args}")
  else
    out=$(curl -s -X POST "$BASE/actions" -H 'content-type: application/json' -d "{\"action\":\"$action\",\"args\":$args}")
  fi
  if [ -n "$expect" ]; then
    if echo "$out" | grep -qF "$expect"; then PASS=$((PASS+1)); echo "PASS  $label -> $out" | head -c 300; echo;
    else FAIL=$((FAIL+1)); echo "FAIL  $label (expected '$expect') -> $out"; fi
  else
    echo "INFO  $label -> $out" | head -c 300; echo
  fi
}
echo "== health + config =="
code=$(curl -s -o /tmp/bw-body.txt -w "%{http_code}" "$BASE/healthz")
echo "INFO  /healthz -> HTTP $code $(cat /tmp/bw-body.txt)"
[ "$code" = "200" ] && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
call "config.get defaults" config.get '{}' '"commissionPercent":10'
call "config.get fare base" config.get '{}' '"fareBaseRs":50'
call "config.get service area" config.get '{}' '"name":"Lahore"'
echo "== geo (live OSM, fallback-safe) =="
call "geo.search Lahore" geo.search '{"q":"Liberty Market Lahore"}' '"results":['
call "geo.search returns a label" geo.search '{"q":"Liberty Market Lahore"}' '"label"'
call "geo.route has source" geo.route '{"fromLat":31.5204,"fromLng":74.3587,"toLat":31.47,"toLng":74.41}' '"source"'
call "geo.route distance" geo.route '{"fromLat":31.5204,"fromLng":74.3587,"toLat":31.47,"toLng":74.41}' '"distanceKm"'
call "geo.suggestFare 5km = 125" geo.suggestFare '{"distanceKm":5}' '"fare":125'
call "geo.suggestFare 0km = min 60" geo.suggestFare '{"distanceKm":0}' '"fare":60'
echo "== driver register =="
call "driver.register" driver.register '{"name":"Bilal Driver","phone":"03009876543","bikeNumber":"LEA-1234","bikeModel":"Honda CD 70","cnic":"35202-1234567-1"}' '"id":1'
call "driver.register duplicate" driver.register '{"name":"Bilal Driver","phone":"03009876543","bikeNumber":"LEA-1234","bikeModel":"Honda CD 70","cnic":"35202-1234567-1"}' 'pehle se registration'
call "setOnline before approve" driver.setOnline '{"driverId":1,"online":1,"lat":31.5204,"lng":74.3587}' 'approve nahi hui'
echo "== owner gate =="
call "ownerStatus anon" ownerStatus '{}' '"authenticated":false'
code=$(curl -s -o /tmp/bw-body.txt -w "%{http_code}" -X POST "$BASE/actions" -H 'content-type: application/json' -d '{"action":"owner.listDrivers","args":{}}')
echo "INFO  owner.listDrivers anon -> HTTP $code $(cat /tmp/bw-body.txt)"
[ "$code" = "403" ] && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
call "verifyOwnerPin wrong" verifyOwnerPin '{"pin":"0000"}' '"ok":false'
call "verifyOwnerPin right" verifyOwnerPin '{"pin":"1234"}' '"ok":true' jar
call "ownerStatus authed" ownerStatus '{}' '"authenticated":true' jar
echo "== owner approve + driver online =="
call "owner.approveDriver" owner.approveDriver '{"driverId":1,"approved":true}' '"ok":true' jar
call "driver.setOnline" driver.setOnline '{"driverId":1,"online":1,"lat":31.5204,"lng":74.3587}' '"ok":true'
echo "== full ride flow =="
call "requestRide" passenger.requestRide '{"passengerName":"Ahmed Test","passengerPhone":"03001234567","pickupLat":31.5204,"pickupLng":74.3587,"pickupLabel":"Liberty Market","dropLat":31.47,"dropLng":74.41,"dropLabel":"DHA Phase 5","offeredFare":200,"paymentMethod":"cash"}' '"status":"requested"'
call "listNearbyDrivers" passenger.listNearbyDrivers '{"lat":31.5204,"lng":74.3587}' 'Bilal Driver'
call "driver.listRequests" driver.listRequests '{"driverId":1}' 'Liberty Market'
call "counterOffer 180" driver.counterOffer '{"rideId":1,"driverId":1,"fare":180}' '"id":1'
call "counterOffer update 170" driver.counterOffer '{"rideId":1,"driverId":1,"fare":170}' '"fare":170'
call "listOffers fare 170" passenger.listOffers '{"rideId":1}' '"fare":170'
call "acceptOffer" passenger.acceptOffer '{"rideId":1,"offerId":1,"passengerPhone":"03001234567"}' '"status":"accepted"'
call "acceptOffer final fare 170" passenger.acceptOffer '{"rideId":1,"offerId":1,"passengerPhone":"03001234567"}' 'ab requested nahi'
call "getRide has driver" passenger.getRide '{"rideId":1}' 'Bilal Driver'
call "updateRideStatus arriving" driver.updateRideStatus '{"rideId":1,"driverId":1,"status":"arriving"}' '"status":"arriving"'
call "updateRideStatus on_trip" driver.updateRideStatus '{"rideId":1,"driverId":1,"status":"on_trip"}' '"status":"on_trip"'
call "updateRideStatus completed" driver.updateRideStatus '{"rideId":1,"driverId":1,"status":"completed"}' '"status":"completed"'
call "myEarnings totalEarned 170" driver.myEarnings '{"driverId":1}' '"totalEarned":170'
call "myEarnings commission 17" driver.myEarnings '{"driverId":1}' '"commissionOwed":17'
call "myEarnings cash 170" driver.myEarnings '{"driverId":1}' '"cashBalance":170'
call "rateRide" passenger.rateRide '{"rideId":1,"rating":5}' '"ok":true'
call "listMyRides completed" passenger.listMyRides '{"phone":"03001234567"}' '"status":"completed"'
call "cancelRide completed fails" passenger.cancelRide '{"rideId":1,"phone":"03001234567"}' 'cancel nahi ho sakti'
echo "== cancel flow (second ride) =="
call "requestRide 2" passenger.requestRide '{"passengerName":"Ahmed Test","passengerPhone":"03001234567","pickupLat":31.5204,"pickupLng":74.3587,"pickupLabel":"Liberty Market","dropLat":31.47,"dropLng":74.41,"dropLabel":"DHA Phase 5","offeredFare":150,"paymentMethod":"cash"}' '"id":2'
call "cancelRide 2" passenger.cancelRide '{"rideId":2,"phone":"03001234567"}' '"ok":true'
echo "== settlement =="
call "requestSettlement too much" driver.requestSettlement '{"driverId":1,"amount":99999,"method":"jazzcash"}' 'zyada nahi ho sakti'
call "requestSettlement 100" driver.requestSettlement '{"driverId":1,"amount":100,"method":"jazzcash"}' '"id":1'
call "listSettlements" owner.listSettlements '{}' '"status":"pending"' jar
call "confirmSettlement" owner.confirmSettlement '{"settlementId":1}' '"ok":true' jar
call "myEarnings cash 70 after settlement" driver.myEarnings '{"driverId":1}' '"cashBalance":70'
call "confirmSettlement twice fails" owner.confirmSettlement '{"settlementId":1}' 'pehle hi confirm' jar
echo "== owner dashboard + settings =="
call "owner.dashboard driversTotal" owner.dashboard '{}' '"driversTotal":1' jar
call "owner.dashboard ridesToday" owner.dashboard '{}' '"ridesToday":2' jar
call "owner.listRides" owner.listRides '{}' '"status":"completed"' jar
call "owner.setCommission" owner.setCommission '{"percent":12}' '"ok":true' jar
call "config commission 12" config.get '{}' '"commissionPercent":12'
call "owner.setFare" owner.setFare '{"fareBaseRs":60,"farePerKmRs":20,"fareMinRs":80}' '"ok":true' jar
call "geo.suggestFare new formula" geo.suggestFare '{"distanceKm":5}' '"fare":160'
call "owner.setCashLimit" owner.setCashLimit '{"cashLimitRs":3000}' '"ok":true' jar
call "owner.setServiceArea" owner.setServiceArea '{"name":"Lahore","centerLat":31.5204,"centerLng":74.3587,"radiusKm":25}' '"ok":true' jar
echo "== validation / errors =="
call "unknown action" nope '{}' 'Unknown action'
call "bad ride id" passenger.getRide '{"rideId":999}' 'Ride nahi mili'
call "geo.search empty" geo.search '{"q":""}' 'invalid args'
echo
echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = "0" ]
