// Probe of the unchanged production validator: fabricated dates and number words it accepts.
import { SPECIALISTS } from "../../../lib/agents/specialists.js";
const patient = { name: "Rex", species: "dog", owner: { name: "Sam" } };
const s = (visit, out) => SPECIALISTS["visit-summary"].validate(out, { visit, patient }).errors;
const r = (visit, out) => SPECIALISTS["owner-reminder"].validate(out, { visit, patient, location: null, now: Date.parse("2027-03-01T09:00:00Z") }).errors;
const base = { reason: "Rex came in for itchy ears.", findings: "Rex has an ear infection.", treatment: "Rex had his ears cleaned." };
console.log("summary 2027-3-4 from record ids:", JSON.stringify(s({ reasonForVisit: "Record identifiers 2027, 3 and 4.", diagnosis: "Healthy", treatmentLog: [{ note: "Exam" }] }, { ...base, whenToCall: "Return on 2027-3-4." })));
console.log("summary weekday:", JSON.stringify(s({ reasonForVisit: "Itchy ears", diagnosis: "Otitis", treatmentLog: [{ note: "Ears cleaned" }] }, { ...base, whenToCall: "Call us if Rex is not better by Friday." })));
console.log("summary number word:", JSON.stringify(s({ reasonForVisit: "Itchy ears", diagnosis: "Otitis", treatmentLog: [{ note: "Ears cleaned" }] }, { ...base, whenToCall: "Call us within two days if Rex is worse." })));
console.log("reminder weekday:", JSON.stringify(r({ followUp: { scheduled: true, date: "2027-03-14T00:00:00.000Z", reason: "Ear recheck" } }, { message: "Hi Sam, Rex is due for his ear recheck on {date}. See you on Monday." })));
