# #302 Requirements checklist

- [x] AC1 uses the web parser and identifies the invalid setting without exposing its value.
- [x] AC2 specifies bounded work per tick, idle expiry, and process shutdown.
- [x] The probe runs only in explicitly instrumented test children and returns counts over IPC.
- [x] The design uses only `lib/audit.js` public methods and avoids behaviour-digest inputs.
- [x] The test plan maps both criteria to unit, integration, and stdio evidence.
