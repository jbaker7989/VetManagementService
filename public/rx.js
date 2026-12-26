// All clinical and agent text enters the DOM as text. This module has no HTML rendering path.
export const canAskRx = (me, status) => me?.role === 'veterinarian' && status?.enabled === true;

export function rxMessage(state) {
  return ({
    loading: 'Asking Rx — checking approved options…',
    timeout: 'The Rx request timed out. Try again after checking the visit.',
    502: 'The Rx model failed to finish. No recommendation was made.',
    503: 'The recommendation log is unavailable. Nothing can be returned or proposed.',
    422: 'This recommendation could not be verified — verify manually.',
    409: 'Prescription recommendations are switched off for this clinic.',
    'no-option': 'No approved option for this species was found.',
  })[state] ?? 'The Rx request could not be completed. Check the visit and try again.';
}

export // #239: weight refusals ask the vet to fix the record; other refusals keep their reason code.
function doseRefusalText(reason) {
  if (reason === 'weight-implausible') return "Check the recorded weight: it is outside the plausible range for this species, so no dose was calculated.";
  if (reason === 'weight-range-unknown') return 'No dose was calculated: there is no plausible weight range for this species. Calculate manually.';
  return `Calculate manually: ${reason ?? 'Dose could not be calculated'}`;
}

function tabletSuggestionText(tablet) {
  if (!tablet || tablet.reason) {
    const reasons = ['outside-tolerance', 'below-smallest-strength', 'no-strengths', 'labeled-maximum'];
    const reason = reasons.includes(tablet?.reason) ? tablet.reason : 'no-strengths';
    return `No tablet suggestion because ${reason}. Verify the formulation and calculate manually.`;
  }
  const signed = tablet.differencePct >= 0 ? `+${tablet.differencePct}` : String(tablet.differencePct);
  return `Tablet suggestion: ${tablet.count} × ${tablet.strengthMg} mg = ${tablet.deliveredMg} mg (${signed}% difference). Verify the formulation.`;
}

export function prescriptionPrefill(option) {
  return { name: option.name, fdaReference: option.cfr, route: option.route, dosage: '', frequency: '', quantity: '', instructions: '' };
}

export function medicationPayload(values) {
  const fields = ['name', 'fdaReference', 'route', 'dosage', 'frequency', 'quantity', 'instructions'];
  if (fields.some((key) => !String(values[key] ?? '').trim())) throw new Error('All prescription fields are required.');
  return { kind: 'medication', medication: Object.fromEntries(fields.map((key) => [key, String(values[key]).trim()])) };
}

const contextKeys = ['species', 'breed', 'weightKg', 'allergies', 'currentMedications', 'supplements', 'pregnancyLactation', 'environment'];
export function contextCorrections(original, edited) {
  const fields = {};
  for (const key of contextKeys) {
    const normal = (value) => key === 'weightKg' ? value === '' || value == null ? null : Number(value) : String(value ?? '');
    if (normal(original[key]) !== normal(edited[key])) fields[key] = normal(edited[key]);
  }
  if (original.weightRecordedAt !== edited.weightRecordedAt) fields.weightDateCorrection = String(edited.weightRecordedAt ?? '');
  return fields;
}

export function needsWeightConfirmation(context, now = Date.now()) {
  if (typeof context.weightKg !== 'number' || !Number.isFinite(context.weightKg) || context.weightKg <= 0) return false;
  const recorded = Date.parse(context.weightRecordedAt);
  return !Number.isFinite(recorded) || recorded > now || now - recorded > (context.weightMaxAgeDays ?? 30) * 86400000;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = String(text);
  if (className) node.className = className;
  return node;
}
function button(text, className = 'ghost-btn') {
  const node = element('button', text, className);
  node.type = 'button';
  return node;
}
function field(form, name, title, value, { multiline = false, required = false, maxLength = 2000, readOnly = false, type = 'text' } = {}) {
  const label = element('label', title);
  const input = element(multiline ? 'textarea' : 'input');
  if (!multiline) input.type = type;
  input.name = name;
  input.value = value ?? '';
  input.required = required;
  input.maxLength = maxLength;
  input.readOnly = readOnly;
  if (type === 'number') { input.min = '0.001'; input.step = 'any'; }
  label.append(input);
  form.append(label);
  return input;
}
const formValues = (form) => Object.fromEntries(new FormData(form));
// #74: no Ask Rx for a patient recorded as deceased (the server refuses it too).
export const patientCanAskRx = (patient) => Boolean(patient) && patient.isActive !== false;
// A stale page's deceased refusal shows the server's own fixed text, not the generic 409 ("switched off") text.
// #185 (Codex N2): so does the provider outage 503 (PROVIDER_UNAVAILABLE); other 503s are the recommendation log.
// #73: so do the patient-record refusals (404 PATIENT_NOT_FOUND, 422 SPECIES_MISSING or INVALID_SPECIES); other 422s are unverifiable.
const SERVER_TEXT_CODES = ['PATIENT_DECEASED', 'PROVIDER_UNAVAILABLE', 'PATIENT_NOT_FOUND', 'SPECIES_MISSING', 'INVALID_SPECIES'];
export const failureMessage = (error) => SERVER_TEXT_CODES.includes(error.code) || error.message === 'The FDA drug catalog is out of date' ? error.message : error.name === 'TimeoutError' || error.name === 'AbortError' ? rxMessage('timeout') : error.status ? rxMessage(error.status) : error.message || rxMessage();
async function jsonRequest(url, body, getSession) {
  const response = await fetch(url, {
    headers: { 'X-Requested-With': 'vet-agent', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { method: 'POST', body: JSON.stringify({ ...body, sessionId: await getSession() }) } : {}),
    signal: AbortSignal.timeout(body?.question ? 175000 : 10000),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || rxMessage(response.status)), { status: response.status, code: result.code });
  return result;
}

let generation = 0;
let controlledExplanationId = 0;
export function attachAskRx(container, { visit, getSession, onProposed = () => {} }) {
  const trigger = button('Ask Rx', 'ghost-btn ask-rx-btn');
  trigger.setAttribute('aria-label', `Ask Rx for visit ${visit.id}`);
  trigger.addEventListener('click', () => openConsultation({ visit, getSession, onProposed }));
  container.append(trigger);
  // Deployment enablement controls visibility; catalog blocking explains availability.
  jsonRequest('/api/rx/status').then((status) => {
    if (status.catalog?.blocked) {
      trigger.disabled = true;
      const reason = element('p', 'The FDA drug catalog is out of date', 'rx-catalog-warning');
      reason.setAttribute('role', 'status');
      container.append(reason);
    }
  }).catch(() => {});
}

async function openConsultation({ visit, getSession, onProposed }) {
  const current = ++generation;
  const panel = document.getElementById('rxPanel');
  panel.replaceChildren();
  panel.hidden = false;
  const heading = element('h2', 'Ask Rx');
  heading.tabIndex = -1;
  const close = button('Close Ask Rx');
  close.addEventListener('click', () => { generation++; panel.hidden = true; });
  const status = element('p', 'Loading clinical record…', 'rx-status');
  status.setAttribute('role', 'status');
  panel.append(heading, close, status);
  heading.focus();
  try {
    const availability = await jsonRequest('/api/rx/status');
    if (current !== generation) return;
    if (availability.catalog?.blocked) { status.textContent = 'The FDA drug catalog is out of date'; return; }
    const context = await jsonRequest(`/api/visits/${encodeURIComponent(visit.id)}/rx-context`);
    if (current !== generation) return;
    status.textContent = 'Confirm the clinical record. Corrections need approval before asking Rx.';
    const form = element('form', undefined, 'rx-context-form');
    field(form, 'species', 'Species', context.species, { required: true, maxLength: 100 });
    field(form, 'breed', 'Breed', context.breed, { maxLength: 200 });
    field(form, 'weightKg', 'Weight (kg)', context.weightKg, { type: 'number' });
    const weightDate = field(form, 'weightRecordedAt', 'Weight recorded at (UTC)', context.weightRecordedAt, { maxLength: 100 });
    if (needsWeightConfirmation(context)) {
      const confirm = button('Confirm current weight', 'ghost-btn rx-confirm-weight');
      confirm.addEventListener('click', async () => {
        if (confirm.disabled) return;
        confirm.disabled = true;
        try {
          const response = await fetch(`/api/patients/${encodeURIComponent(visit.patientId)}/confirm-weight`, {
            method: 'POST', headers: { 'X-Requested-With': 'vet-agent', 'Content-Type': 'application/json' },
            body: JSON.stringify({ weightKg: context.weightKg }), signal: AbortSignal.timeout(10000),
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || 'Could not confirm the weight. Try again.');
          if (current !== generation) return;
          context.weightKg = result.weightKg;
          context.weightRecordedAt = result.weightRecordedAt;
          weightDate.value = result.weightRecordedAt;
          confirm.hidden = true;
          status.textContent = 'Current weight re-confirmed. Confirm the clinical record and ask Rx.';
        } catch (error) {
          if (current !== generation) return;
          status.textContent = failureMessage(error);
          confirm.disabled = false;
        }
      });
      form.append(confirm);
    }
    form.append(element('p', 'A date correction is proposed as a clinical note. The original server timestamp remains the basis for dose calculation; verify an incorrect or stale weight manually.', 'rx-help'));
    if (context.weightDateCorrection) form.append(element('p', `Recorded date correction: ${context.weightDateCorrection}`, 'rx-help'));
    field(form, 'allergies', 'Allergies (or "none known")', context.allergies, { maxLength: 1000 });
    field(form, 'currentMedications', 'Current medications', context.currentMedications, { multiline: true });
    field(form, 'supplements', 'Supplements', context.supplements, { multiline: true });
    field(form, 'pregnancyLactation', 'Pregnancy / lactation', context.pregnancyLactation, { maxLength: 500 });
    field(form, 'environment', 'Environment', context.environment, { multiline: true, maxLength: 1000 });
    field(form, 'question', 'Question for Rx', '', { required: true, multiline: true, maxLength: 4000 });
    const submit = button('Confirm and ask Rx');
    submit.type = 'submit';
    form.append(submit);
    panel.append(form);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (submit.disabled || !form.reportValidity()) return;
      submit.disabled = true;
      panel.querySelector('.rx-recommendation')?.remove();
      const edited = formValues(form);
      const corrections = contextCorrections(context, edited);
      try {
        if (Object.keys(corrections).length) {
          status.textContent = 'Submitting corrections for approval…';
          await jsonRequest(`/api/visits/${encodeURIComponent(visit.id)}/rx-proposals`, { kind: 'patient', fields: corrections }, getSession);
          if (current !== generation) return;
          status.textContent = 'Record corrections are pending approval in the review queue. Approve them, then reopen Ask Rx to use the updated record.';
          onProposed();
          return;
        }
        status.textContent = rxMessage('loading');
        const result = await jsonRequest(`/api/visits/${encodeURIComponent(visit.id)}/rx-consultations`, { question: edited.question }, getSession);
        if (current !== generation) return;
        if (!result.recommendation) throw Object.assign(new Error(), { status: 422 });
        status.textContent = 'Review the label and confirm all prescribing details.';
        panel.append(renderRecommendation(result.recommendation, (option, target) => prescriptionForm(target, option, { visit, getSession, onProposed }), result.catalog));
        submit.disabled = false;
      } catch (error) {
        if (current !== generation) return;
        status.textContent = failureMessage(error);
        submit.disabled = false;
      }
    });
  } catch (error) {
    if (current === generation) status.textContent = failureMessage(error);
  }
}

export function renderRecommendation(recommendation, onPrescribe, catalog) {
  const card = element('section', undefined, 'rx-recommendation');
  if (catalog?.stale) {
    const warning = element('p', `The FDA drug catalog is ${catalog.ageDays} days old (from ${catalog.asOf}). The scheduled update may have failed. Check with your administrator.`, 'rx-catalog-warning');
    warning.setAttribute('role', 'status');
    card.append(warning);
  }
  if (recommendation.questions?.length) {
    const questions = element('section', undefined, 'rx-questions');
    questions.append(element('h3', 'Open questions'));
    for (const question of recommendation.questions) questions.append(element('p', question));
    card.append(questions);
  }
  if (recommendation.noApprovedOption) {
    card.append(element('p', rxMessage('no-option')));
    if (recommendation.noApprovedOptionReason) card.append(element('p', recommendation.noApprovedOptionReason));
  } else if (!recommendation.options?.length) card.append(element('p', rxMessage(422)));
  for (const option of (recommendation.options ?? []).slice(0, 5)) {
    const item = element('article', undefined, 'rx-option');
    item.append(element('h3', option.name));
    const citation = element('a', option.cfr);
    const number = /^21 CFR (\d+\.\d+)$/.exec(option.cfr)?.[1];
    if (number) { citation.href = `https://www.ecfr.gov/current/title-21/section-${number}`; citation.target = '_blank'; citation.rel = 'noopener noreferrer'; }
    item.append(citation, element('p', `Route: ${option.route} · Rx-only: ${option.rxOnly ? 'Yes' : 'No'}`));
    item.append(element('h4', 'Quoted label amount'), element('blockquote', option.labelAmountQuote));
    if (option.indicationsQuote) item.append(element('p', `Indications: ${option.indicationsQuote}`));
    if (option.dose?.kind === 'calculated') {
      option.dose.phases.forEach((phase, index) => {
        item.append(element('p', `${phase.label ? `${phase.label}: ` : ''}${phase.formula}`, 'rx-dose'));
        const tablet = option.tabletSuggestions?.[index];
        item.append(element('p', tabletSuggestionText(tablet)));
      });
    } else item.append(element('p', doseRefusalText(option.dose?.reason), 'rx-dose'));
    for (const alert of option.safetyAlerts ?? []) {
      const line = element('p', undefined, 'rx-safety-alert');
      line.append(element('strong', 'Safety alert'), document.createTextNode(`: ${alert.text}`));
      item.append(line);
    }
    for (const caution of option.cautions ?? []) {
      const line = element('p', undefined, 'rx-caution');
      line.append(element('strong', caution.source === 'label' ? 'label' : 'clinical knowledge — verify'), document.createTextNode(`: ${caution.text}`));
      item.append(line);
    }
    const prescribe = button('Prescribe this', 'ghost-btn rx-prescribe');
    if (['II', 'III', 'IV', 'V'].includes(option.deaSchedule)) {
      const badge = element('p', `Controlled substance (C-${option.deaSchedule})`, 'rx-controlled-badge');
      const explanation = element('p', 'Controlled substances are not prescribed from Rx recommendations. Record them manually for prescriber approval.', 'rx-help');
      explanation.id = `rx-controlled-${++controlledExplanationId}`;
      prescribe.disabled = true;
      prescribe.setAttribute('aria-describedby', explanation.id);
      item.append(badge, explanation);
    }
    prescribe.addEventListener('click', () => { if (!prescribe.disabled) onPrescribe?.(option, item); });
    item.append(prescribe);
    card.append(item);
  }
  card.append(element('p', `Catalog as of ${recommendation.catalogAsOf}${recommendation.catalogVersion ? ` · Version ${recommendation.catalogVersion}` : ''}`, 'rx-catalog'));
  return card;
}

function prescriptionForm(target, option, { visit, getSession, onProposed }) {
  if (target.querySelector('.rx-prescription-form')) return;
  const form = element('form', undefined, 'rx-prescription-form');
  form.append(element('h4', 'Confirm prescription details'));
  const prefill = prescriptionPrefill(option);
  for (const [key, label, maxLength] of [['name', 'Drug', 200], ['fdaReference', 'FDA reference', 100], ['route', 'Label route', 100], ['dosage', 'Dose', 100], ['frequency', 'Frequency', 100], ['quantity', 'Quantity', 100], ['instructions', 'Owner instructions', 1000]]) {
    field(form, key, label, prefill[key], { required: true, readOnly: ['name', 'fdaReference', 'route'].includes(key), maxLength });
  }
  const submit = button('Propose prescription for approval');
  submit.type = 'submit';
  const status = element('p', '', 'rx-prescription-status');
  status.setAttribute('role', 'status');
  form.append(submit, status);
  target.append(form);
  form.elements.dosage.focus();
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled || !form.reportValidity()) return;
    submit.disabled = true;
    try {
      await jsonRequest(`/api/visits/${encodeURIComponent(visit.id)}/rx-proposals`, medicationPayload(formValues(form)), getSession);
      status.textContent = 'Prescription pending approval in the normal review queue.';
      onProposed();
    } catch (error) { status.textContent = failureMessage(error); submit.disabled = false; }
  });
}
