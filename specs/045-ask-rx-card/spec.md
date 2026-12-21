# #45 MA-03: Ask Rx form and recommendation card

As a veterinarian, I want a form to ask for options and a clear card of the answer,
so I can compare drugs, see the label and dose math, and start a prescription in one click.

Acceptance criteria copied from issue #45:

1. An 'Ask Rx' button appears on a visit only for veterinarians and only when the Rx agent is enabled for the clinic (flag from MA-07).
2. The form shows and lets the vet confirm or correct: species, breed, weight and its recorded date, current medications and supplements, pregnancy/lactation, environment, and the question. Corrections are proposed as normal record changes, not silently saved.
3. The card lists up to 5 options, each with drug name, CFR citation (linking to the eCFR section), route, Rx-only flag, the quoted label amount, the calculated dose range and tablet suggestion from MA-05, and cautions marked 'label' or 'clinical knowledge — verify'.
4. Open questions from the agent are shown first when present.
5. 'Prescribe this' pre-fills a medication proposal (drug, `fdaReference`, label route); the vet must enter or confirm dose, frequency, quantity and owner instructions before it is proposed. It then needs prescriber approval (MA-06).
6. Loading, timeout, model failure, log-unavailable and 'no approved option for this species' states each have a distinct message.
7. All agent text is escaped (browser test with an injection payload in the answer).

Round-one plan also requires catalogAsOf/catalogVersion, explicit 422 verify-manually and 409
switched-off states. Prescriber-only approval is delegated to #48; this story uses normal approval.

Edge cases: absent/stale weight, unparseable dose, missing patient/visit, non-vet/machine caller,
unavailable audit, changed form data pending approval, repeated submit and unknown optional fields.
Catalog editing and prescriber-only approval (#48) are out of scope.
