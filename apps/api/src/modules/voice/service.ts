import crypto from 'node:crypto';
import {
  canTransition,
  createVoiceIntentParser,
  hasIndicScript,
  localeToVoiceLanguage,
  phoneticPhrase,
  phoneticToken,
  voiceLanguageToLocale,
  type ParsedVoiceIntent,
  type TimePreference,
  type VoiceAppointmentSummary,
  type VoiceClinicOption,
  type VoiceConfirmationCard,
  type VoiceContext,
  type VoiceDoctorOption,
  type VoiceLanguage,
  type VoiceQueueStatusSummary,
  type VoiceResolveRequest,
  type VoiceResolveResponse,
  type VoiceServiceOption,
  type VoiceSlotOption,
} from '@clinicq/shared';
import type { AuthUser } from '../../types/express.d.ts';
import { prisma } from '../../config/db.js';
import { env } from '../../config/env.js';
import { formatVisitDateInTimezone } from '../../utils/timezone.js';
import { listPatientAppointments } from '../appointments/service.js';
import { getPatientQueueSnapshot } from '../queue/service.js';
import { getPublicDoctorSlots } from '../slots/service.js';

const parser = createVoiceIntentParser();
const KOLKATA_TZ = 'Asia/Kolkata';

type Locale = 'en' | 'te' | 'hi';

function normalizeName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^(?:dr\.?|doctor|डॉ\.?|डॉक्टर|డా\.?|డాక్టర్)\s+/i, '')
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[] = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i += 1) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const temp = dp[j]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n]!;
}

function matchDoctors(
  query: string,
  doctors: VoiceDoctorOption[],
): { exact: VoiceDoctorOption[]; partial: VoiceDoctorOption[] } {
  const qNorm = normalizeName(query);
  if (!qNorm) return { exact: [], partial: [] };
  const queryIsIndic = hasIndicScript(query);
  const qTokens = qNorm.split(' ').filter((t) => t.length >= 2);
  const qPhonTokens = qNorm
    .split(' ')
    .map((t) => phoneticToken(t))
    .filter((t) => t.length >= 2);
  const qPhonPhrase = phoneticPhrase(qNorm);

  const exact: VoiceDoctorOption[] = [];
  const partial: VoiceDoctorOption[] = [];

  for (const doc of doctors) {
    const dNorm = normalizeName(doc.name);
    if (!queryIsIndic && dNorm === qNorm) {
      exact.push(doc);
      continue;
    }

    const dTokens = dNorm.split(' ').filter(Boolean);
    const dPhonTokens = dNorm.split(' ').map((t) => phoneticToken(t)).filter(Boolean);
    const dPhonPhrase = phoneticPhrase(dNorm);

    const isSubstr = !queryIsIndic && (dNorm.includes(qNorm) || qNorm.includes(dNorm));
    const tokenPrefix =
      !queryIsIndic &&
      qTokens.length > 0 &&
      qTokens.every((qt) =>
        dTokens.some((dt) => dt.startsWith(qt) || (qt.length >= 4 && levenshtein(qt, dt) <= 2)),
      );
    const singleTokenFuzzy =
      !queryIsIndic &&
      qTokens.length === 1 &&
      qTokens[0]!.length >= 4 &&
      dTokens.some((dt) => levenshtein(qTokens[0]!, dt) <= 2 || dt.includes(qTokens[0]!));

    // Cross-script (Telugu/Hindi -> English DB) or phonetic match: ALWAYS ask user to confirm (`partial`).
    const phonSubstr =
      qPhonPhrase.length >= 3 &&
      (dPhonPhrase.includes(qPhonPhrase) || qPhonPhrase.includes(dPhonPhrase));
    const phonTokenMatch =
      qPhonTokens.length > 0 &&
      qPhonTokens.every((qt) =>
        dPhonTokens.some(
          (dt) =>
            dt === qt ||
            dt.startsWith(qt) ||
            qt.startsWith(dt) ||
            (qt.length >= 4 && levenshtein(qt, dt) <= 2),
        ),
      );
    const phonAnyStrongToken =
      queryIsIndic &&
      qPhonTokens.some(
        (qt) =>
          qt.length >= 4 &&
          dPhonTokens.some((dt) => dt.startsWith(qt) || qt.startsWith(dt) || levenshtein(qt, dt) <= 2),
      );

    if (
      isSubstr ||
      tokenPrefix ||
      singleTokenFuzzy ||
      phonSubstr ||
      phonTokenMatch ||
      phonAnyStrongToken
    ) {
      partial.push(doc);
    }
  }

  return { exact, partial };
}

function matchClinics(
  query: string,
  clinics: VoiceClinicOption[],
): { exact: VoiceClinicOption[]; partial: VoiceClinicOption[] } {
  const q = query.toLowerCase().trim();
  const queryIsIndic = hasIndicScript(query);
  const qPhonTokens = q
    .split(/\s+/)
    .map((t) => phoneticToken(t))
    .filter((t) => t.length >= 2 && !['klinik', 'aspatal', 'hospital', 'asupatri', 'ker', 'kar'].includes(t));
  const qPhonAll = phoneticPhrase(q);

  const exact: VoiceClinicOption[] = [];
  const partial: VoiceClinicOption[] = [];
  for (const c of clinics) {
    const name = c.name.toLowerCase();
    const addr = c.address.toLowerCase();
    if (!queryIsIndic && (name === q || c.slug.toLowerCase() === q)) {
      exact.push(c);
      continue;
    }
    const directSubstr = !queryIsIndic && (name.includes(q) || addr.includes(q) || q.includes(name));
    const cPhonName = phoneticPhrase(c.name);
    const cPhonAddr = phoneticPhrase(c.address);
    const cPhonTokens = `${c.name} ${c.address}`
      .split(/\s+/)
      .map((t) => phoneticToken(t))
      .filter((t) => t.length >= 2);

    const phonMatch =
      (qPhonAll.length >= 4 && (cPhonName.includes(qPhonAll) || cPhonAddr.includes(qPhonAll))) ||
      (qPhonTokens.length > 0 &&
        qPhonTokens.every((qt) =>
          cPhonTokens.some(
            (ct) =>
              ct === qt ||
              ct.startsWith(qt) ||
              (qt.length >= 4 && levenshtein(qt, ct) <= 2),
          ),
        ));

    if (directSubstr || phonMatch) {
      partial.push(c);
    }
  }
  return { exact, partial };
}

function addDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function getLocalMinutes(isoString: string, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(isoString));
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return h * 60 + m;
}

function formatSlotShort(isoString: string, timeZone: string, lang: VoiceLanguage): string {
  return new Intl.DateTimeFormat(lang, {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    numberingSystem: 'latn',
  }).format(new Date(isoString));
}

function formatDateShort(dateStr: string, lang: VoiceLanguage): string {
  return new Intl.DateTimeFormat(lang, {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    numberingSystem: 'latn',
  }).format(new Date(`${dateStr}T00:00:00.000Z`));
}

function matchesTimePreference(
  isoString: string,
  timeZone: string,
  pref: TimePreference,
): boolean {
  if (pref === 'any') return true;
  const mins = getLocalMinutes(isoString, timeZone);
  if (pref === 'morning') return mins < 12 * 60;
  if (pref === 'afternoon') return mins >= 12 * 60 && mins < 16 * 60;
  if (pref === 'evening') return mins >= 16 * 60;
  return true;
}

function pick<T>(locale: Locale, map: { en: T; te: T; hi: T }): T {
  return map[locale];
}

function formatSlotReplyText(
  locale: Locale,
  doctorName: string,
  dateStr: string,
  slots: VoiceSlotOption[],
  lang: VoiceLanguage,
): string {
  const dateLbl = formatDateShort(dateStr, lang);
  const sample = slots
    .slice(0, 4)
    .map((s) => formatSlotShort(s.slotStart, s.timezone, lang))
    .join(', ');
  return pick(locale, {
    en: `Found ${slots.length} open slot(s) for ${doctorName} on ${dateLbl}: ${sample}. Tap a slot below to review and confirm.`,
    te: `${dateLbl}న ${doctorName} కోసం ${slots.length} ఖాళీ స్లాట్‌లు ఉన్నాయి: ${sample}. నిర్ధారించడానికి క్రింద ఒక స్లాట్‌ను ఎంచుకోండి.`,
    hi: `${dateLbl} को ${doctorName} के लिए ${slots.length} खाली स्लॉट उपलब्ध हैं: ${sample}। पुष्टि करने के लिए नीचे कोई स्लॉट चुनें।`,
  });
}

function disclaimerText(locale: Locale): string {
  return pick(locale, {
    en: 'Note: ClinicQ cannot provide medical advice, diagnosis, or prescriptions. For urgent symptoms, please seek immediate medical care.',
    te: 'గమనిక: ClinicQ వైద్య సలహా, రోగ నిర్ధారణ లేదా మందుల వివరాలు ఇవ్వదు. అత్యవసర పరిస్థితుల్లో వెంటనే ఆసుపత్రిని సంప్రదించండి.',
    hi: 'नोट: ClinicQ चिकित्सा सलाह, निदान या दवा नहीं बता सकता। आपातकालीन स्थिति में कृपया तुरंत डॉक्टर से मिलें।',
  });
}

function emptyResponse(
  intent: VoiceResolveResponse['intent'],
  language: VoiceLanguage,
  reply: string,
  context: VoiceContext,
): VoiceResolveResponse {
  return {
    intent,
    language,
    reply,
    spokenReply: reply,
    needsAuth: false,
    needsClarification: false,
    needsMedicalDisclaimer: false,
    clarification: null,
    clinics: [],
    doctors: [],
    services: [],
    slots: [],
    alternativeSlots: [],
    appointments: null,
    queueStatus: null,
    confirmation: null,
    nextContext: { ...context, lastIntent: intent, lastLanguage: language },
  };
}

function toApptSummary(
  a: Awaited<ReturnType<typeof listPatientAppointments>>['upcoming'][number],
): VoiceAppointmentSummary {
  const minsUntil = (a.slotStart.getTime() - Date.now()) / 60_000;
  return {
    id: a.id,
    refCode: a.refCode,
    clinicId: a.clinic.id,
    clinicName: a.clinic.name,
    doctorId: a.doctor.id,
    doctorName: a.doctor.user.name,
    specialization: a.doctor.specialization,
    timezone: a.clinic.timezone,
    slotStart: a.slotStart.toISOString(),
    slotEnd: a.slotEnd.toISOString(),
    tokenNo: a.tokenNo,
    status: a.status,
    canModify: canTransition(a.status, 'cancelled') && minsUntil >= env.CUTOFF_MINUTES,
  };
}

async function findAlternativeSlots(
  doctorId: string,
  startDateStr: string,
  timeZone: string,
  viewerUserId?: string,
  excludeDateStr?: string,
): Promise<VoiceSlotOption[]> {
  const alternatives: VoiceSlotOption[] = [];
  for (let offset = 0; offset <= 6 && alternatives.length < 6; offset += 1) {
    const candidateDate = addDays(startDateStr, offset);
    if (excludeDateStr && candidateDate === excludeDateStr) continue;
    try {
      const res = await getPublicDoctorSlots(doctorId, candidateDate, viewerUserId);
      const open = res.slots.filter((s) => s.status === 'available');
      for (const s of open.slice(0, 2)) {
        alternatives.push({
          slotStart: s.slotStart,
          slotEnd: s.slotEnd,
          tokenNo: s.tokenNo,
          visitDate: candidateDate,
          timezone: timeZone,
          recommended: s.recommended,
          recommendationReason: s.recommendationReason,
        });
        if (alternatives.length >= 6) break;
      }
    } catch {
      // Skip dates where doctor lookup fails
    }
  }
  return alternatives;
}

export async function resolveVoiceRequest(
  req: VoiceResolveRequest,
  actor?: AuthUser,
): Promise<VoiceResolveResponse> {
  const prevContext: VoiceContext = req.context ?? {};
  const todayStr = formatVisitDateInTimezone(new Date(), KOLKATA_TZ);

  // Always parse raw text server-side so tampered client parsedIntent cannot bypass validation
  const parsed: ParsedVoiceIntent = req.text
    ? parser.parse(req.text, req.language)
    : req.parsedIntent
      ? parser.parse(req.parsedIntent.rawText || '', req.language)
      : {
          intent: prevContext.lastIntent ?? 'book',
          rawText: '',
          language: req.language,
          entities: {
            clinic: null,
            doctor: null,
            specialization: null,
            service: null,
            dateText: null,
            date: null,
            dateError: null,
            timePreference: 'any',
            exactTime: null,
            area: null,
            nearMe: false,
            appointmentRef: null,
            language: req.language,
          },
          confidence: 1,
          needsMedicalDisclaimer: false,
          containsSensitiveInput: false,
          isAmbiguous: false,
        };

  const language: VoiceLanguage = req.text
    ? parsed.language
    : (req.language ?? prevContext.lastLanguage ?? localeToVoiceLanguage('en'));
  const locale: Locale = voiceLanguageToLocale(language);

  // If user typed/spoke an OTP or password, warn immediately without echoing it
  if (parsed.containsSensitiveInput) {
    const warn = pick(locale, {
      en: 'For your safety, please do not speak or type OTPs, PINs, or passwords in the assistant. Use the sign-in screen instead.',
      te: 'మీ భద్రత కోసం దయచేసి ఓటీపీ, పిన్ లేదా పాస్‌వర్డ్‌ను అసిస్టెంట్‌లో చెప్పకండి. సైన్-ఇన్ స్క్రీన్ ఉపయోగించండి.',
      hi: 'सुरक्षा के लिए कृपया असिस्टेंट में ओटीपी, पिन या पासवर्ड न बोलें। साइन-इन स्क्रीन का उपयोग करें।',
    });
    return emptyResponse('unknown', language, warn, prevContext);
  }

  // Merge direct selection clicks (follow-up buttons) into context
  const mergedContext: VoiceContext = {
    ...prevContext,
    ...(req.selection?.clinicId ? { clinicId: req.selection.clinicId } : {}),
    ...(req.selection?.doctorId ? { doctorId: req.selection.doctorId } : {}),
    ...(req.selection?.serviceId ? { serviceId: req.selection.serviceId } : {}),
    ...(req.selection?.visitDate ? { visitDate: req.selection.visitDate } : {}),
    ...(req.selection?.slotStart ? { selectedSlotStart: req.selection.slotStart } : {}),
    ...(req.selection?.appointmentId ? { pendingAppointmentId: req.selection.appointmentId } : {}),
  };

  // Load real clinics, doctors, services from PostgreSQL
  const [clinicRows, doctorRows, serviceRows] = await Promise.all([
    prisma.clinic.findMany({
      orderBy: { name: 'asc' },
      select: { id: true, name: true, address: true, slug: true, timezone: true },
    }),
    prisma.doctor.findMany({
      where: { isActive: true },
      orderBy: { user: { name: 'asc' } },
      select: {
        id: true,
        clinicId: true,
        specialization: true,
        roomLabel: true,
        slotMinutes: true,
        clinic: { select: { name: true } },
        user: { select: { name: true } },
      },
    }),
    prisma.clinicService.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      select: { id: true, clinicId: true, name: true, durationMinutes: true },
    }),
  ]);

  const allClinics: VoiceClinicOption[] = clinicRows;
  const allDoctors: VoiceDoctorOption[] = doctorRows.map((d) => ({
    id: d.id,
    clinicId: d.clinicId,
    clinicName: d.clinic.name,
    name: d.user.name,
    specialization: d.specialization,
    roomLabel: d.roomLabel,
    slotMinutes: d.slotMinutes,
  }));
  const allServices: VoiceServiceOption[] = serviceRows;

  // Determine effective intent (preserve multi-turn flow when user taps an option or replies with a missing field)
  let intent = parsed.intent;
  if (
    req.selection &&
    !req.text &&
    (prevContext.pendingAction === 'reschedule' || prevContext.lastIntent === 'reschedule')
  ) {
    intent = 'reschedule';
  } else if (
    req.selection &&
    !req.text &&
    (prevContext.pendingAction === 'cancel' || prevContext.lastIntent === 'cancel')
  ) {
    intent = 'cancel';
  } else if (req.selection && !req.text && prevContext.lastIntent) {
    intent = prevContext.lastIntent;
  } else if (
    intent === 'unknown' &&
    prevContext.awaitingField &&
    (parsed.entities.date ||
      parsed.entities.dateError ||
      parsed.entities.exactTime ||
      parsed.entities.timePreference !== 'any' ||
      parsed.entities.area ||
      parsed.entities.doctor ||
      parsed.entities.clinic)
  ) {
    intent = prevContext.lastIntent ?? 'book';
  }

  // Handle medical disclaimer boundary (non-EMR)
  const disclaimer = parsed.needsMedicalDisclaimer ? disclaimerText(locale) : '';
  const withDisclaimer = (res: VoiceResolveResponse): VoiceResolveResponse => {
    if (!parsed.needsMedicalDisclaimer) return res;
    return {
      ...res,
      needsMedicalDisclaimer: true,
      reply: `${disclaimer}\n\n${res.reply}`,
      spokenReply: `${disclaimer} ${res.spokenReply}`,
    };
  };

  // Handle explicit invalid/past date immediately for scheduling intents
  const isSchedulingIntent =
    intent === 'book' || intent === 'find_slots' || intent === 'reschedule';
  if (isSchedulingIntent && parsed.entities.dateError === 'invalid') {
    const msg = pick(locale, {
      en: `"${parsed.entities.dateText ?? 'that date'}" is not a valid calendar date. Please pick today or a future date (YYYY-MM-DD).`,
      te: `"${parsed.entities.dateText ?? 'ఆ తేదీ'}" సరైన తేదీ కాదు. దయచేసి ఈరోజు లేదా భవిష్యత్ తేదీని ఎంచుకోండి.`,
      hi: `"${parsed.entities.dateText ?? 'वह तिथि'}" मान्य कैलेंडर तिथि नहीं है। कृपया आज या आने वाली कोई तिथि चुनें।`,
    });
    const out = emptyResponse(intent, language, msg, {
      ...mergedContext,
      awaitingField: 'date',
    });
    out.needsClarification = true;
    out.clarification = { field: 'date', reason: 'invalid_date' };
    return withDisclaimer(out);
  }
  if (isSchedulingIntent && parsed.entities.dateError === 'past') {
    const msg = pick(locale, {
      en: `I cannot book or search slots for a past date (${parsed.entities.dateText ?? ''}). Please choose today (${todayStr}) or a later date.`,
      te: `గతించిన తేదీకి (${parsed.entities.dateText ?? ''}) అపాయింట్‌మెంట్ బుక్ చేయడం సాధ్యం కాదు. దయచేసి ఈరోజు (${todayStr}) లేదా తర్వాతి తేదీని ఎంచుకోండి.`,
      hi: `बीती हुई तिथि (${parsed.entities.dateText ?? ''}) के लिए बुकिंग नहीं हो सकती। कृपया आज (${todayStr}) या आगे की तिथि चुनें।`,
    });
    const out = emptyResponse(intent, language, msg, {
      ...mergedContext,
      awaitingField: 'date',
    });
    out.needsClarification = true;
    out.clarification = { field: 'date', reason: 'past_date' };
    return withDisclaimer(out);
  }

  // Handle "near me" without clinic coordinates
  const areaQuery = req.selection?.area ?? parsed.entities.area;
  if (parsed.entities.nearMe && !areaQuery && !parsed.entities.clinic) {
    const msg = pick(locale, {
      en: 'Clinic GPS coordinates are not stored yet, so I cannot detect clinics near you automatically. Which area or locality would you like to search? Here are our registered clinics:',
      te: 'క్లినిక్ GPS కోఆర్డినేట్లు అందుబాటులో లేవు, కాబట్టి మీ దగ్గరలోని క్లినిక్‌లను నేరుగా కనుగొనలేను. మీరు ఏ ప్రాంతంలో వెతకాలనుకుంటున్నారు? మా నమోదైన క్లినిక్‌లు ఇవి:',
      hi: 'क्लिनिक के जीपीएस निर्देशांक उपलब्ध नहीं हैं, इसलिए मैं आपके पास का क्लिनिक अपने आप नहीं खोज सकता। आप किस इलाके में खोजना चाहते हैं? यहाँ हमारे पंजीकृत क्लिनिक हैं:',
    });
    const out = emptyResponse(
      intent === 'unknown' ? 'search_clinics' : intent,
      language,
      msg,
      { ...mergedContext, awaitingField: 'area' },
    );
    out.needsClarification = true;
    out.clinics = allClinics;
    out.clarification = {
      field: 'area',
      reason: 'no_coordinates',
      options: allClinics.map((c) => ({
        label: c.name,
        value: c.id,
        subtitle: c.address,
        selection: { clinicId: c.id },
      })),
    };
    return withDisclaimer(out);
  }

  // --- PATIENT-ONLY INTENTS ---
  if (
    intent === 'upcoming' ||
    intent === 'history' ||
    intent === 'queue_status' ||
    intent === 'cancel' ||
    intent === 'reschedule'
  ) {
    if (!actor || actor.role !== 'patient') {
      const msg = pick(locale, {
        en: 'Please sign in as a patient to view your token, appointments, or make changes.',
        te: 'మీ టోకెన్, అపాయింట్‌మెంట్లు చూడటానికి లేదా మార్పులు చేయడానికి దయచేసి రోగిగా సైన్ ఇన్ చేయండి.',
        hi: 'अपना टोकन, अपॉइंटमेंट देखने या बदलाव करने के लिए कृपया रोगी के रूप में साइन इन करें।',
      });
      const out = emptyResponse(intent, language, msg, mergedContext);
      out.needsAuth = true;
      return withDisclaimer(out);
    }

    if (intent === 'queue_status') {
      try {
        const snapshot = await getPatientQueueSnapshot(
          actor.sub,
          req.selection?.appointmentId ?? undefined,
        );
        const queueStatus: VoiceQueueStatusSummary = {
          appointmentId: snapshot.appointmentId,
          doctorName: snapshot.doctorName,
          clinicName: snapshot.clinicName,
          roomLabel: snapshot.roomLabel,
          yourToken: snapshot.yourToken,
          nowServingToken: snapshot.nowServingToken,
          patientsAhead: snapshot.patientsAhead,
          status: snapshot.status,
          queueStatus: snapshot.queueStatus,
          delayNote: snapshot.delayNote,
          waitMin: snapshot.waitEstimate.minMinutes,
          waitMax: snapshot.waitEstimate.maxMinutes,
        };
        const msg = pick(locale, {
          en: `Your token is #${snapshot.yourToken} with ${snapshot.doctorName}. Now serving #${snapshot.nowServingToken}, with ${snapshot.patientsAhead} patient(s) ahead. Estimated wait: ${snapshot.waitEstimate.minMinutes} to ${snapshot.waitEstimate.maxMinutes} minutes.`,
          te: `${snapshot.doctorName} వద్ద మీ టోకెన్ #${snapshot.yourToken}. ప్రస్తుతం #${snapshot.nowServingToken} జరుగుతోంది, మీ ముందు ${snapshot.patientsAhead} మంది ఉన్నారు. అంచనా వేచి ఉండే సమయం: ${snapshot.waitEstimate.minMinutes} నుండి ${snapshot.waitEstimate.maxMinutes} నిమిషాలు.`,
          hi: `${snapshot.doctorName} के पास आपका टोकन #${snapshot.yourToken} है। अभी #${snapshot.nowServingToken} चल रहा है, आपके आगे ${snapshot.patientsAhead} रोगी हैं। अनुमानित प्रतीक्षा: ${snapshot.waitEstimate.minMinutes} से ${snapshot.waitEstimate.maxMinutes} मिनट।`,
        });
        const out = emptyResponse(intent, language, msg, mergedContext);
        out.queueStatus = queueStatus;
        return withDisclaimer(out);
      } catch {
        const msg = pick(locale, {
          en: 'You do not have an active queue token right now. Would you like to book an appointment?',
          te: 'ప్రస్తుతం మీకు యాక్టివ్ క్యూ టోకెన్ లేదు. కొత్త అపాయింట్‌మెంట్ బుక్ చేయమంటారా?',
          hi: 'अभी आपका कोई सक्रिय कतार टोकन नहीं है। क्या आप नया अपॉइंटमेंट बुक करना चाहेंगे?',
        });
        return withDisclaimer(emptyResponse(intent, language, msg, mergedContext));
      }
    }

    const { upcoming, past } = await listPatientAppointments(actor.sub);
    const upcomingSummaries = upcoming.map(toApptSummary);
    const pastSummaries = past.map(toApptSummary);

    if (intent === 'upcoming') {
      const msg =
        upcomingSummaries.length === 0
          ? pick(locale, {
              en: 'You have no upcoming appointments. Say "book an appointment" to get started.',
              te: 'మీకు రాబోయే అపాయింట్‌మెంట్లు లేవు. ప్రారంభించడానికి "అపాయింట్‌మెంట్ బుక్ చేయండి" అని చెప్పండి.',
              hi: 'आपका कोई आगामी अपॉइंटमेंट नहीं है। शुरू करने के लिए "अपॉइंटमेंट बुक करें" कहें।',
            })
          : pick(locale, {
              en: `You have ${upcomingSummaries.length} upcoming appointment(s). Next: #${upcomingSummaries[0]!.tokenNo} with ${upcomingSummaries[0]!.doctorName} on ${formatSlotShort(upcomingSummaries[0]!.slotStart, upcomingSummaries[0]!.timezone, language)}.`,
              te: `మీకు ${upcomingSummaries.length} రాబోయే అపాయింట్‌మెంట్లు ఉన్నాయి. తదుపరిది: ${upcomingSummaries[0]!.doctorName} వద్ద టోకెన్ #${upcomingSummaries[0]!.tokenNo}.`,
              hi: `आपके ${upcomingSummaries.length} आगामी अपॉइंटमेंट हैं। अगला: ${upcomingSummaries[0]!.doctorName} के साथ टोकन #${upcomingSummaries[0]!.tokenNo}।`,
            });
      const out = emptyResponse(intent, language, msg, mergedContext);
      out.appointments = { upcoming: upcomingSummaries, past: [] };
      return withDisclaimer(out);
    }

    if (intent === 'history') {
      const msg =
        pastSummaries.length === 0
          ? pick(locale, {
              en: 'You have no past appointments yet.',
              te: 'మీకు ఇంకా గత అపాయింట్‌మెంట్లు లేవు.',
              hi: 'आपका अभी तक कोई पिछला अपॉइंटमेंट नहीं है।',
            })
          : pick(locale, {
              en: `You have ${pastSummaries.length} past visit(s). Showing your recent history below.`,
              te: `మీకు ${pastSummaries.length} గత విజిట్లు ఉన్నాయి. వివరాలు క్రింద చూడండి.`,
              hi: `आपकी ${pastSummaries.length} पिछली विज़िट हैं। विवरण नीचे देखें।`,
            });
      const out = emptyResponse(intent, language, msg, mergedContext);
      out.appointments = { upcoming: [], past: pastSummaries.slice(0, 10) };
      return withDisclaimer(out);
    }

    // Cancel or Reschedule: resolve target appointment STRICTLY within actor's own upcoming appointments
    const requestedRef = parsed.entities.appointmentRef;
    const requestedApptId = req.selection?.appointmentId ?? mergedContext.pendingAppointmentId;
    let target: VoiceAppointmentSummary | undefined;

    if (requestedRef) {
      target = upcomingSummaries.find((a) => a.refCode?.toUpperCase() === requestedRef);
      if (!target) {
        const msg = pick(locale, {
          en: `No upcoming appointment with reference ${requestedRef} was found in your account.`,
          te: `మీ ఖాతాలో రిఫరెన్స్ ${requestedRef} గల రాబోయే అపాయింట్‌మెంట్ కనుగొనబడలేదు.`,
          hi: `आपके खाते में संदर्भ ${requestedRef} वाला कोई आगामी अपॉइंटमेंट नहीं मिला।`,
        });
        return withDisclaimer(emptyResponse(intent, language, msg, mergedContext));
      }
    } else if (requestedApptId) {
      target = upcomingSummaries.find((a) => a.id === requestedApptId);
    } else if (parsed.entities.doctor) {
      const matches = upcomingSummaries.filter((a) =>
        normalizeName(a.doctorName).includes(normalizeName(parsed.entities.doctor!)),
      );
      if (matches.length === 1) target = matches[0];
    } else if (upcomingSummaries.length === 1) {
      target = upcomingSummaries[0];
    }

    if (!target) {
      if (upcomingSummaries.length === 0) {
        const msg = pick(locale, {
          en: `You have no upcoming appointments to ${intent}.`,
          te: `${intent === 'cancel' ? 'రద్దు చేయడానికి' : 'మార్చడానికి'} మీకు రాబోయే అపాయింట్‌మెంట్లు లేవు.`,
          hi: `${intent === 'cancel' ? 'रद्द करने' : 'बदलने'} के लिए आपके पास कोई आगामी अपॉइंटमेंट नहीं है।`,
        });
        return withDisclaimer(emptyResponse(intent, language, msg, mergedContext));
      }
      const msg = pick(locale, {
        en: `Which appointment would you like to ${intent}?`,
        te: `మీరు ఏ అపాయింట్‌మెంట్‌ను ${intent === 'cancel' ? 'రద్దు చేయాలనుకుంటున్నారు' : 'మార్చాలనుకుంటున్నారు'}?`,
        hi: `आप कौन सा अपॉइंटमेंट ${intent === 'cancel' ? 'रद्द करना' : 'बदलना'} चाहते हैं?`,
      });
      const out = emptyResponse(intent, language, msg, {
        ...mergedContext,
        pendingAction: intent,
        awaitingField: 'appointment',
      });
      out.needsClarification = true;
      out.appointments = { upcoming: upcomingSummaries, past: [] };
      out.clarification = {
        field: 'appointment',
        reason: 'ambiguous',
        options: upcomingSummaries.map((a) => ({
          label: `#${a.tokenNo} · ${a.doctorName}`,
          value: a.id,
          subtitle: `${formatDateShort(formatVisitDateInTimezone(new Date(a.slotStart), a.timezone), language)} · ${formatSlotShort(a.slotStart, a.timezone, language)}${a.refCode ? ` · ${a.refCode}` : ''}`,
          selection: { appointmentId: a.id },
        })),
      };
      return withDisclaimer(out);
    }

    const patientUser = await prisma.user.findUnique({
      where: { id: actor.sub },
      select: { name: true },
    });

    if (intent === 'cancel') {
      const confirmation: VoiceConfirmationCard = {
        action: 'cancel',
        idempotencyKey: crypto.randomUUID(),
        clinic: { id: target.clinicId, name: target.clinicName, timezone: target.timezone },
        doctor: { id: target.doctorId, name: target.doctorName, specialization: target.specialization },
        service: null,
        date: formatVisitDateInTimezone(new Date(target.slotStart), target.timezone),
        slotStart: target.slotStart,
        slotEnd: target.slotEnd,
        tokenNo: target.tokenNo,
        patientName: patientUser?.name ?? 'Patient',
        appointmentId: target.id,
        refCode: target.refCode,
        cutoffOk: target.canModify,
      };
      const msg = target.canModify
        ? pick(locale, {
            en: `Please confirm cancelling token #${target.tokenNo} with ${target.doctorName} at ${formatSlotShort(target.slotStart, target.timezone, language)}.`,
            te: `${target.doctorName} వద్ద టోకెన్ #${target.tokenNo} రద్దు చేయడానికి దయచేసి నిర్ధారించండి.`,
            hi: `${target.doctorName} के साथ टोकन #${target.tokenNo} रद्द करने की कृपया पुष्टि करें।`,
          })
        : pick(locale, {
            en: `Changes are closed within ${env.CUTOFF_MINUTES} minutes of your appointment slot.`,
            te: `అపాయింట్‌మెంట్‌కు ${env.CUTOFF_MINUTES} నిమిషాల లోపు మార్పులు చేయలేరు.`,
            hi: `अपॉइंटमेंट से ${env.CUTOFF_MINUTES} मिनट के भीतर बदलाव नहीं किया जा सकता।`,
          });
      const out = emptyResponse(intent, language, msg, {
        ...mergedContext,
        pendingAction: 'cancel',
        pendingAppointmentId: target.id,
      });
      out.confirmation = confirmation;
      return withDisclaimer(out);
    }

    // Reschedule: check cutoff first, then load real slots for target doctor
    if (!target.canModify) {
      const msg = pick(locale, {
        en: `This appointment cannot be rescheduled within ${env.CUTOFF_MINUTES} minutes of the slot.`,
        te: `స్లాట్‌కు ${env.CUTOFF_MINUTES} నిమిషాల లోపు ఈ అపాయింట్‌మెంట్‌ను మార్చలేరు.`,
        hi: `स्लॉट से ${env.CUTOFF_MINUTES} मिनट के भीतर यह अपॉइंटमेंट नहीं बदला जा सकता।`,
      });
      return withDisclaimer(emptyResponse(intent, language, msg, mergedContext));
    }

    const rescheduleDate =
      parsed.entities.date ??
      req.selection?.visitDate ??
      mergedContext.visitDate ??
      formatVisitDateInTimezone(new Date(target.slotStart), target.timezone);

    const slotData = await getPublicDoctorSlots(target.doctorId, rescheduleDate, actor.sub);
    let openSlots: VoiceSlotOption[] = slotData.slots
      .filter((s) => s.status === 'available' && s.slotStart !== target.slotStart)
      .map((s) => ({
        slotStart: s.slotStart,
        slotEnd: s.slotEnd,
        tokenNo: s.tokenNo,
        visitDate: rescheduleDate,
        timezone: slotData.timezone,
        recommended: s.recommended,
        recommendationReason: s.recommendationReason,
      }));

    if (parsed.entities.timePreference !== 'any') {
      openSlots = openSlots.filter((s) =>
        matchesTimePreference(s.slotStart, slotData.timezone, parsed.entities.timePreference),
      );
    }
    if (parsed.entities.exactTime) {
      const [eh = 0, em = 0] = parsed.entities.exactTime.split(':').map(Number);
      const exactMins = eh * 60 + em;
      const exactMatch = openSlots.filter(
        (s) => getLocalMinutes(s.slotStart, slotData.timezone) === exactMins,
      );
      if (exactMatch.length > 0) openSlots = exactMatch;
    }

    const chosenSlot = req.selection?.slotStart
      ? openSlots.find((s) => s.slotStart === req.selection!.slotStart)
      : undefined;

    if (chosenSlot) {
      const out = emptyResponse(
        intent,
        language,
        pick(locale, {
          en: `Please confirm moving your appointment with ${target.doctorName} to ${formatDateShort(chosenSlot.visitDate, language)} at ${formatSlotShort(chosenSlot.slotStart, chosenSlot.timezone, language)}.`,
          te: `${target.doctorName} అపాయింట్‌మెంట్‌ను ${formatDateShort(chosenSlot.visitDate, language)} ${formatSlotShort(chosenSlot.slotStart, chosenSlot.timezone, language)}కు మార్చడానికి నిర్ధారించండి.`,
          hi: `${target.doctorName} के अपॉइंटमेंट को ${formatDateShort(chosenSlot.visitDate, language)} ${formatSlotShort(chosenSlot.slotStart, chosenSlot.timezone, language)} पर बदलने की पुष्टि करें।`,
        }),
        {
          ...mergedContext,
          pendingAction: 'reschedule',
          pendingAppointmentId: target.id,
          visitDate: chosenSlot.visitDate,
          selectedSlotStart: chosenSlot.slotStart,
        },
      );
      out.confirmation = {
        action: 'reschedule',
        idempotencyKey: crypto.randomUUID(),
        clinic: { id: target.clinicId, name: target.clinicName, timezone: target.timezone },
        doctor: { id: target.doctorId, name: target.doctorName, specialization: target.specialization },
        service: null,
        date: chosenSlot.visitDate,
        slotStart: chosenSlot.slotStart,
        slotEnd: chosenSlot.slotEnd,
        tokenNo: chosenSlot.tokenNo,
        patientName: patientUser?.name ?? 'Patient',
        appointmentId: target.id,
        refCode: target.refCode,
        previousSlotStart: target.slotStart,
        cutoffOk: true,
      };
      return withDisclaimer(out);
    }

    if (openSlots.length === 0) {
      const alternatives = await findAlternativeSlots(
        target.doctorId,
        todayStr,
        slotData.timezone,
        actor.sub,
        rescheduleDate,
      );
      const out = emptyResponse(
        intent,
        language,
        pick(locale, {
          en: `No alternative slots are available for ${target.doctorName} on ${formatDateShort(rescheduleDate, language)}. Here are the next available openings.`,
          te: `${formatDateShort(rescheduleDate, language)}న ${target.doctorName} కోసం వేరే స్లాట్‌లు లేవు. తదుపరి ఖాళీ స్లాట్‌లు ఇవి.`,
          hi: `${formatDateShort(rescheduleDate, language)} को ${target.doctorName} के लिए कोई अन्य स्लॉट नहीं है। अगले उपलब्ध स्लॉट नीचे हैं।`,
        }),
        { ...mergedContext, pendingAction: 'reschedule', pendingAppointmentId: target.id },
      );
      out.alternativeSlots = alternatives;
      return withDisclaimer(out);
    }

    const out = emptyResponse(
      intent,
      language,
      pick(locale, {
        en: `Select a new slot below to reschedule your appointment with ${target.doctorName} (${formatDateShort(rescheduleDate, language)}).`,
        te: `${target.doctorName} అపాయింట్‌మెంట్ మార్చడానికి క్రింద కొత్త స్లాట్ ఎంచుకోండి.`,
        hi: `${target.doctorName} का अपॉइंटमेंट बदलने के लिए नीचे नया स्लॉट चुनें।`,
      }),
      {
        ...mergedContext,
        pendingAction: 'reschedule',
        pendingAppointmentId: target.id,
        visitDate: rescheduleDate,
        awaitingField: 'slot',
      },
    );
    out.slots = openSlots.slice(0, 8);
    out.needsClarification = true;
    out.clarification = { field: 'slot', reason: 'missing' };
    return withDisclaimer(out);
  }

  // --- SEARCH CLINICS ---
  if (intent === 'search_clinics') {
    let matches = allClinics;
    if (areaQuery) {
      const aq = areaQuery.toLowerCase();
      matches = allClinics.filter(
        (c) => c.address.toLowerCase().includes(aq) || c.name.toLowerCase().includes(aq),
      );
    } else if (parsed.entities.clinic) {
      const cm = matchClinics(parsed.entities.clinic, allClinics);
      if (cm.exact.length === 0 && cm.partial.length >= 1) {
        const msg = pick(locale, {
          en: `Did you mean ${cm.partial.map((c) => c.name).join(' or ')}? Please confirm the clinic.`,
          te: `మీరు ${cm.partial.map((c) => c.name).join(' లేదా ')} అని అర్థమా? దయచేసి క్లినిక్‌ను నిర్ధారించండి.`,
          hi: `क्या आपका मतलब ${cm.partial.map((c) => c.name).join(' या ')} है? कृपया क्लिनिक की पुष्टि करें।`,
        });
        const out = emptyResponse(intent, language, msg, {
          ...mergedContext,
          awaitingField: 'clinic',
        });
        out.needsClarification = true;
        out.clinics = cm.partial;
        out.clarification = {
          field: 'clinic',
          reason: 'ambiguous',
          options: cm.partial.map((c) => ({
            label: c.name,
            value: c.id,
            subtitle: c.address,
            selection: { clinicId: c.id },
          })),
        };
        return withDisclaimer(out);
      }
      matches = cm.exact;
    }

    const msg =
      matches.length === 0
        ? pick(locale, {
            en: 'I could not find a matching clinic in ClinicQ. Here are all registered clinics.',
            te: 'ఆ ప్రాంతంలో క్లినిక్ కనుగొనబడలేదు. నమోదైన క్లినిక్‌లు అన్నీ ఇవి.',
            hi: 'उस इलाके में कोई क्लिनिक नहीं मिला। यहाँ सभी पंजीकृत क्लिनिक हैं।',
          })
        : pick(locale, {
            en: `Found ${matches.length} clinic(s): ${matches.map((c) => c.name).join(', ')}.`,
            te: `${matches.length} క్లినిక్‌లు ఉన్నాయి: ${matches.map((c) => c.name).join(', ')}.`,
            hi: `${matches.length} क्लिनिक मिले: ${matches.map((c) => c.name).join(', ')}।`,
          });

    const out = emptyResponse(intent, language, msg, mergedContext);
    out.clinics = matches.length > 0 ? matches : allClinics;
    return withDisclaimer(out);
  }

  // --- RESOLVE CLINIC ---
  let selectedClinic: VoiceClinicOption | undefined = mergedContext.clinicId
    ? allClinics.find((c) => c.id === mergedContext.clinicId)
    : undefined;

  if (!selectedClinic && parsed.entities.clinic) {
    const cm = matchClinics(parsed.entities.clinic, allClinics);
    if (cm.exact.length === 1) {
      selectedClinic = cm.exact[0];
    } else if (cm.partial.length >= 1) {
      const msg = pick(locale, {
        en: `Did you mean ${cm.partial.map((c) => c.name).join(' or ')}? Please choose a clinic.`,
        te: `మీరు ${cm.partial.map((c) => c.name).join(' లేదా ')} అని అర్థమా? దయచేసి ఎంచుకోండి.`,
        hi: `क्या आपका मतलब ${cm.partial.map((c) => c.name).join(' या ')} है? कृपया चुनें।`,
      });
      const out = emptyResponse(intent, language, msg, { ...mergedContext, awaitingField: 'clinic' });
      out.needsClarification = true;
      out.clinics = cm.partial;
      out.clarification = {
        field: 'clinic',
        reason: 'ambiguous',
        options: cm.partial.map((c) => ({
          label: c.name,
          value: c.id,
          subtitle: c.address,
          selection: { clinicId: c.id },
        })),
      };
      return withDisclaimer(out);
    }
  } else if (!selectedClinic && areaQuery) {
    const aq = areaQuery.toLowerCase();
    const areaMatches = allClinics.filter((c) => c.address.toLowerCase().includes(aq));
    if (areaMatches.length === 1) {
      selectedClinic = areaMatches[0];
    } else if (areaMatches.length > 1) {
      const out = emptyResponse(
        intent,
        language,
        pick(locale, {
          en: `Multiple clinics are in ${areaQuery}. Which one would you like?`,
          te: `${areaQuery}లో అనేక క్లినిక్‌లు ఉన్నాయి. ఏది ఎంచుకుంటారు?`,
          hi: `${areaQuery} में कई क्लिनिक हैं। आप कौन सा चुनना चाहेंगे?`,
        }),
        { ...mergedContext, awaitingField: 'clinic' },
      );
      out.needsClarification = true;
      out.clinics = areaMatches;
      out.clarification = {
        field: 'clinic',
        reason: 'ambiguous',
        options: areaMatches.map((c) => ({
          label: c.name,
          value: c.id,
          subtitle: c.address,
          selection: { clinicId: c.id },
        })),
      };
      return withDisclaimer(out);
    }
  }

  // --- SEARCH DOCTORS ---
  const candidateDoctors = selectedClinic
    ? allDoctors.filter((d) => d.clinicId === selectedClinic!.id)
    : allDoctors;

  if (intent === 'search_doctors') {
    let matches = candidateDoctors;
    if (parsed.entities.specialization) {
      const spec = parsed.entities.specialization.toLowerCase();
      matches = matches.filter((d) => d.specialization.toLowerCase().includes(spec));
    }
    if (parsed.entities.doctor) {
      const dm = matchDoctors(parsed.entities.doctor, matches);
      if (dm.exact.length > 0) {
        matches = dm.exact;
      } else if (dm.partial.length > 0) {
        const msg = pick(locale, {
          en: `Did you mean ${dm.partial.map((d) => d.name).join(' or ')}? Please confirm which doctor.`,
          te: `మీరు ${dm.partial.map((d) => d.name).join(' లేదా ')} అని అర్థమా? దయచేసి వైద్యుడిని ఎంచుకోండి.`,
          hi: `क्या आपका मतलब ${dm.partial.map((d) => d.name).join(' या ')} है? कृपया डॉक्टर चुनें।`,
        });
        const out = emptyResponse(intent, language, msg, { ...mergedContext, awaitingField: 'doctor' });
        out.needsClarification = true;
        out.doctors = dm.partial;
        out.clarification = {
          field: 'doctor',
          reason: 'ambiguous',
          options: dm.partial.map((d) => ({
            label: d.name,
            value: d.id,
            subtitle: `${d.specialization} · ${d.clinicName}`,
            selection: { clinicId: d.clinicId, doctorId: d.id },
          })),
        };
        return withDisclaimer(out);
      } else {
        matches = [];
      }
    }

    const msg =
      matches.length === 0
        ? pick(locale, {
            en: 'No matching doctors were found. Here are the available doctors.',
            te: 'ఆ వివరాలతో వైద్యులు కనుగొనబడలేదు. అందుబాటులో ఉన్న వైద్యులు ఇవి.',
            hi: 'उस विवरण से कोई डॉक्टर नहीं मिला। उपलब्ध डॉक्टर नीचे हैं।',
          })
        : pick(locale, {
            en: `Found ${matches.length} doctor(s): ${matches.map((d) => `${d.name} (${d.specialization})`).join(', ')}.`,
            te: `${matches.length} మంది వైద్యులు ఉన్నారు: ${matches.map((d) => d.name).join(', ')}.`,
            hi: `${matches.length} डॉक्टर मिले: ${matches.map((d) => d.name).join(', ')}।`,
          });
    const out = emptyResponse(intent, language, msg, mergedContext);
    out.doctors = matches.length > 0 ? matches : candidateDoctors;
    return withDisclaimer(out);
  }

  // --- UNKNOWN INTENT ---
  if (intent === 'unknown') {
    const msg = pick(locale, {
      en: 'I can help you find clinics or doctors, check available slots, book, reschedule, cancel appointments, or check your live token. Try: "Book Dr. Kavitha Reddy tomorrow morning".',
      te: 'క్లినిక్‌లు లేదా వైద్యులను వెతకడానికి, ఖాళీ స్లాట్‌లు చూడటానికి, బుక్ చేయడానికి, మార్చడానికి, రద్దు చేయడానికి లేదా మీ లైవ్ టోకెన్ తెలుసుకోవడానికి నేను సహాయం చేయగలను.',
      hi: 'मैं क्लिनिक या डॉक्टर खोजने, खाली स्लॉट देखने, बुकिंग करने, बदलने, रद्द करने या आपका लाइव टोकन बताने में मदद कर सकता हूं।',
    });
    const out = emptyResponse('unknown', language, msg, mergedContext);
    out.clinics = allClinics.slice(0, 3);
    return withDisclaimer(out);
  }

  // --- BOOK / FIND_SLOTS ---
  let selectedDoctor: VoiceDoctorOption | undefined = req.selection?.doctorId
    ? allDoctors.find((d) => d.id === req.selection!.doctorId)
    : undefined;

  if (!selectedDoctor && parsed.entities.doctor) {
    const dm = matchDoctors(parsed.entities.doctor, candidateDoctors);
    if (dm.exact.length === 1) {
      selectedDoctor = dm.exact[0];
    } else if (dm.partial.length >= 1) {
      // STRICT RULE: never silently match partial/similar doctor names (e.g. "Dr. Rajesh" vs "Dr. Rajeshwar Rao")
      const msg = pick(locale, {
        en:
          dm.partial.length === 1
            ? `Did you mean ${dm.partial[0]!.name} (${dm.partial[0]!.specialization})? Please confirm before I check slots.`
            : `I found ${dm.partial.length} matching doctors. Please choose one:`,
        te:
          dm.partial.length === 1
            ? `మీరు ${dm.partial[0]!.name} (${dm.partial[0]!.specialization}) అని అర్థమా? దయచేసి నిర్ధారించండి.`
            : `${dm.partial.length} మంది వైద్యులు సరిపోలారు. ఒకరిని ఎంచుకోండి:`,
        hi:
          dm.partial.length === 1
            ? `क्या आपका मतलब ${dm.partial[0]!.name} (${dm.partial[0]!.specialization}) है? कृपया पुष्टि करें।`
            : `${dm.partial.length} डॉक्टर मिले। कृपया एक चुनें:`,
      });
      const out = emptyResponse(intent, language, msg, {
        ...mergedContext,
        ...(parsed.entities.date ? { visitDate: parsed.entities.date } : {}),
        ...(parsed.entities.timePreference !== 'any'
          ? { timePreference: parsed.entities.timePreference }
          : {}),
        ...(parsed.entities.exactTime ? { exactTime: parsed.entities.exactTime } : {}),
        awaitingField: 'doctor',
      });
      out.needsClarification = true;
      out.doctors = dm.partial;
      out.clarification = {
        field: 'doctor',
        reason: 'ambiguous',
        options: dm.partial.map((d) => ({
          label: d.name,
          value: d.id,
          subtitle: `${d.specialization} · ${d.clinicName}`,
          selection: { clinicId: d.clinicId, doctorId: d.id },
        })),
      };
      return withDisclaimer(out);
    } else {
      const msg = pick(locale, {
        en: `I could not find "${parsed.entities.doctor}" in our active doctors. Please choose a doctor below:`,
        te: `"${parsed.entities.doctor}" పేరుతో వైద్యుడు కనుగొనబడలేదు. క్రింది వైద్యులలో ఒకరిని ఎంచుకోండి:`,
        hi: `"${parsed.entities.doctor}" नाम से कोई डॉक्टर नहीं मिला। कृपया नीचे से चुनें:`,
      });
      const out = emptyResponse(intent, language, msg, { ...mergedContext, awaitingField: 'doctor' });
      out.needsClarification = true;
      out.doctors = candidateDoctors;
      out.clarification = {
        field: 'doctor',
        reason: 'not_found',
        options: candidateDoctors.map((d) => ({
          label: d.name,
          value: d.id,
          subtitle: `${d.specialization} · ${d.clinicName}`,
          selection: { clinicId: d.clinicId, doctorId: d.id },
        })),
      };
      return withDisclaimer(out);
    }
  }

  if (!selectedDoctor && parsed.entities.specialization) {
    const spec = parsed.entities.specialization.toLowerCase();
    const specMatches = candidateDoctors.filter((d) =>
      d.specialization.toLowerCase().includes(spec),
    );
    if (specMatches.length === 1) {
      selectedDoctor = specMatches[0];
    } else if (specMatches.length > 1) {
      const out = emptyResponse(
        intent,
        language,
        pick(locale, {
          en: `Multiple ${parsed.entities.specialization} doctors are available. Which doctor do you prefer?`,
          te: `అనేక మంది ${parsed.entities.specialization} వైద్యులు ఉన్నారు. ఎవరిని ఎంచుకుంటారు?`,
          hi: `कई ${parsed.entities.specialization} डॉक्टर उपलब्ध हैं। आप किसे चुनना चाहेंगे?`,
        }),
        { ...mergedContext, awaitingField: 'doctor' },
      );
      out.needsClarification = true;
      out.doctors = specMatches;
      out.clarification = {
        field: 'doctor',
        reason: 'ambiguous',
        options: specMatches.map((d) => ({
          label: d.name,
          value: d.id,
          subtitle: `${d.specialization} · ${d.clinicName}`,
          selection: { clinicId: d.clinicId, doctorId: d.id },
        })),
      };
      return withDisclaimer(out);
    }
  }

  if (!selectedDoctor && mergedContext.doctorId) {
    selectedDoctor = allDoctors.find((d) => d.id === mergedContext.doctorId);
  }

  // If clinic not yet selected and doctor not yet selected, ask for doctor (or clinic if >1 clinic)
  if (!selectedDoctor) {
    if (!selectedClinic && allClinics.length > 1) {
      const out = emptyResponse(
        intent,
        language,
        pick(locale, {
          en: 'Which clinic would you like to visit?',
          te: 'మీరు ఏ క్లినిక్‌కు వెళ్లాలనుకుంటున్నారు?',
          hi: 'आप किस क्लिनिक में जाना चाहते हैं?',
        }),
        { ...mergedContext, awaitingField: 'clinic' },
      );
      out.needsClarification = true;
      out.clinics = allClinics;
      out.clarification = {
        field: 'clinic',
        reason: 'missing',
        options: allClinics.map((c) => ({
          label: c.name,
          value: c.id,
          subtitle: c.address,
          selection: { clinicId: c.id },
        })),
      };
      return withDisclaimer(out);
    }
    const effectiveClinic = selectedClinic ?? allClinics[0];
    const docList = effectiveClinic
      ? allDoctors.filter((d) => d.clinicId === effectiveClinic.id)
      : allDoctors;
    const out = emptyResponse(
      intent,
      language,
      pick(locale, {
        en: 'Which doctor would you like to book?',
        te: 'మీరు ఏ వైద్యుడితో అపాయింట్‌మెంట్ బుక్ చేయాలనుకుంటున్నారు?',
        hi: 'आप किस डॉक्टर के साथ अपॉइंटमेंट बुक करना चाहते हैं?',
      }),
      {
        ...mergedContext,
        clinicId: effectiveClinic?.id ?? mergedContext.clinicId,
        ...(parsed.entities.date ? { visitDate: parsed.entities.date } : {}),
        ...(parsed.entities.timePreference !== 'any'
          ? { timePreference: parsed.entities.timePreference }
          : {}),
        ...(parsed.entities.exactTime ? { exactTime: parsed.entities.exactTime } : {}),
        awaitingField: 'doctor',
      },
    );
    out.needsClarification = true;
    out.doctors = docList;
    out.clarification = {
      field: 'doctor',
      reason: 'missing',
      options: docList.map((d) => ({
        label: d.name,
        value: d.id,
        subtitle: `${d.specialization} · ${d.clinicName}`,
        selection: { clinicId: d.clinicId, doctorId: d.id },
      })),
    };
    return withDisclaimer(out);
  }

  selectedClinic = allClinics.find((c) => c.id === selectedDoctor.clinicId) ?? selectedClinic;

  // Match optional clinic service
  const clinicServices = allServices.filter((s) => s.clinicId === selectedDoctor.clinicId);
  let selectedService: VoiceServiceOption | null = mergedContext.serviceId
    ? (clinicServices.find((s) => s.id === mergedContext.serviceId) ?? null)
    : null;
  if (!selectedService && parsed.entities.service) {
    const svcNorm = parsed.entities.service.toLowerCase();
    selectedService =
      clinicServices.find((s) => s.name.toLowerCase().includes(svcNorm)) ??
      clinicServices.find((s) => svcNorm.includes(s.name.toLowerCase())) ??
      null;
  }

  // Date & time preference
  const visitDate = parsed.entities.date ?? req.selection?.visitDate ?? mergedContext.visitDate;
  const timePreference: TimePreference =
    parsed.entities.timePreference !== 'any'
      ? parsed.entities.timePreference
      : (mergedContext.timePreference ?? 'any');
  const exactTime = parsed.entities.exactTime ?? mergedContext.exactTime ?? null;

  if (!visitDate) {
    const nextCtx: VoiceContext = {
      ...mergedContext,
      clinicId: selectedDoctor.clinicId,
      doctorId: selectedDoctor.id,
      serviceId: selectedService?.id ?? null,
      timePreference,
      exactTime,
      awaitingField: 'date',
    };
    const msg = pick(locale, {
      en: `What date would you like to see ${selectedDoctor.name}? You can say today, tomorrow, or choose a date.`,
      te: `${selectedDoctor.name} కోసం మీరు ఏ తేదీని ఎంచుకుంటారు? ఈరోజు, రేపు అని చెప్పండి లేదా క్రింద ఎంచుకోండి.`,
      hi: `${selectedDoctor.name} के लिए आप कौन सी तिथि चाहते हैं? आज, कल बोलें या नीचे चुनें।`,
    });
    const out = emptyResponse(intent, language, msg, nextCtx);
    out.needsClarification = true;
    out.doctors = [selectedDoctor];
    out.services = clinicServices;
    out.clarification = {
      field: 'date',
      reason: 'missing',
      options: [0, 1, 2].map((d) => {
        const ds = addDays(todayStr, d);
        return {
          label: d === 0 ? pick(locale, { en: 'Today', te: 'ఈరోజు', hi: 'आज' }) : formatDateShort(ds, language),
          value: ds,
          subtitle: ds,
          selection: { clinicId: selectedDoctor.clinicId, doctorId: selectedDoctor.id, visitDate: ds },
        };
      }),
    };
    return withDisclaimer(out);
  }

  // Reject past date carried in context
  if (visitDate < todayStr) {
    const msg = pick(locale, {
      en: `Date ${visitDate} is in the past. Please choose today (${todayStr}) or a later date.`,
      te: `${visitDate} గతించిన తేదీ. దయచేసి ఈరోజు (${todayStr}) లేదా తర్వాతి తేదీని ఎంచుకోండి.`,
      hi: `तिथि ${visitDate} बीत चुकी है। कृपया आज (${todayStr}) या आगे की तिथि चुनें।`,
    });
    const out = emptyResponse(intent, language, msg, {
      ...mergedContext,
      clinicId: selectedDoctor.clinicId,
      doctorId: selectedDoctor.id,
      visitDate: null,
      awaitingField: 'date',
    });
    out.needsClarification = true;
    out.clarification = { field: 'date', reason: 'past_date' };
    return withDisclaimer(out);
  }

  // Fetch REAL availability via existing slot engine (respects schedules, holidays, split shifts, bookings, waitlist holds, Redis soft holds)
  const slotResp = await getPublicDoctorSlots(selectedDoctor.id, visitDate, actor?.sub);
  const allOpen: VoiceSlotOption[] = slotResp.slots
    .filter((s) => s.status === 'available')
    .map((s) => ({
      slotStart: s.slotStart,
      slotEnd: s.slotEnd,
      tokenNo: s.tokenNo,
      visitDate,
      timezone: slotResp.timezone,
      recommended: s.recommended,
      recommendationReason: s.recommendationReason,
    }));

  // If user selected a specific slotStart explicitly, build Confirmation Card (do NOT book yet!)
  const explicitSlotStart = req.selection?.slotStart;
  if (explicitSlotStart) {
    const pickedSlot = allOpen.find((s) => s.slotStart === explicitSlotStart);
    if (!pickedSlot) {
      const alternatives =
        allOpen.length > 0
          ? allOpen.slice(0, 6)
          : await findAlternativeSlots(selectedDoctor.id, todayStr, slotResp.timezone, actor?.sub, visitDate);
      const out = emptyResponse(
        intent,
        language,
        pick(locale, {
          en: 'That slot is no longer available. Please choose one of the alternative slots below.',
          te: 'ఆ స్లాట్ ఇప్పుడు అందుబాటులో లేదు. క్రింద ఉన్న ప్రత్యామ్నాయ స్లాట్‌ను ఎంచుకోండి.',
          hi: 'वह स्लॉट अब उपलब्ध नहीं है। कृपया नीचे दिए गए विकल्पों में से चुनें।',
        }),
        { ...mergedContext, clinicId: selectedDoctor.clinicId, doctorId: selectedDoctor.id, visitDate },
      );
      out.alternativeSlots = alternatives;
      out.services = clinicServices;
      return withDisclaimer(out);
    }

    let patientName = 'Guest (Sign in required)';
    if (actor && actor.role === 'patient') {
      const p = await prisma.user.findUnique({ where: { id: actor.sub }, select: { name: true } });
      patientName = p?.name ?? 'Patient';
    }

    const msg =
      actor && actor.role === 'patient'
        ? pick(locale, {
            en: `Ready to book ${selectedDoctor.name} at ${selectedClinic?.name ?? ''} on ${formatDateShort(visitDate, language)} at ${formatSlotShort(pickedSlot.slotStart, slotResp.timezone, language)}. Tap Confirm to book token #${pickedSlot.tokenNo}.`,
            te: `${selectedClinic?.name ?? ''}లో ${selectedDoctor.name} కోసం ${formatDateShort(visitDate, language)} ${formatSlotShort(pickedSlot.slotStart, slotResp.timezone, language)} స్లాట్ సిద్ధంగా ఉంది. టోకెన్ #${pickedSlot.tokenNo} బుక్ చేయడానికి నిర్ధారించండి.`,
            hi: `${selectedClinic?.name ?? ''} में ${selectedDoctor.name} के लिए ${formatDateShort(visitDate, language)} ${formatSlotShort(pickedSlot.slotStart, slotResp.timezone, language)} स्लॉट तैयार है। टोकन #${pickedSlot.tokenNo} बुक करने के लिए पुष्टि करें।`,
          })
        : pick(locale, {
            en: `Slot ${formatSlotShort(pickedSlot.slotStart, slotResp.timezone, language)} with ${selectedDoctor.name} is open. Please sign in to confirm your booking.`,
            te: `${selectedDoctor.name} వద్ద ${formatSlotShort(pickedSlot.slotStart, slotResp.timezone, language)} స్లాట్ ఖాళీగా ఉంది. బుకింగ్ నిర్ధారించడానికి దయచేసి సైన్ ఇన్ చేయండి.`,
            hi: `${selectedDoctor.name} के पास ${formatSlotShort(pickedSlot.slotStart, slotResp.timezone, language)} स्लॉट उपलब्ध है। पुष्टि के लिए कृपया साइन इन करें।`,
          });

    const out = emptyResponse(intent, language, msg, {
      clinicId: selectedDoctor.clinicId,
      doctorId: selectedDoctor.id,
      serviceId: selectedService?.id ?? null,
      visitDate,
      timePreference,
      exactTime,
      selectedSlotStart: pickedSlot.slotStart,
      pendingAction: 'book',
      lastIntent: intent,
      lastLanguage: language,
      awaitingField: null,
    });
    out.needsAuth = !actor || actor.role !== 'patient';
    out.doctors = [selectedDoctor];
    out.services = clinicServices;
    out.confirmation = {
      action: 'book',
      idempotencyKey: crypto.randomUUID(),
      clinic: {
        id: selectedDoctor.clinicId,
        name: selectedClinic?.name ?? selectedDoctor.clinicName,
        timezone: slotResp.timezone,
      },
      doctor: {
        id: selectedDoctor.id,
        name: selectedDoctor.name,
        specialization: selectedDoctor.specialization,
        roomLabel: selectedDoctor.roomLabel,
      },
      service: selectedService
        ? {
            id: selectedService.id,
            name: selectedService.name,
            durationMinutes: selectedService.durationMinutes,
          }
        : null,
      date: visitDate,
      slotStart: pickedSlot.slotStart,
      slotEnd: pickedSlot.slotEnd,
      tokenNo: pickedSlot.tokenNo,
      patientName,
      cutoffOk: true,
    };
    return withDisclaimer(out);
  }

  // Filter open slots by timePreference / exactTime
  let filteredSlots = allOpen;
  if (timePreference !== 'any') {
    filteredSlots = filteredSlots.filter((s) =>
      matchesTimePreference(s.slotStart, slotResp.timezone, timePreference),
    );
  }
  let exactMatchedSlot: VoiceSlotOption | undefined;
  if (exactTime) {
    const [eh = 0, em = 0] = exactTime.split(':').map(Number);
    const targetMins = eh * 60 + em;
    exactMatchedSlot = filteredSlots.find(
      (s) => getLocalMinutes(s.slotStart, slotResp.timezone) === targetMins,
    );
    if (!exactMatchedSlot) {
      // Also check outside timePreference in case user said "10 AM evening" etc.
      exactMatchedSlot = allOpen.find(
        (s) => getLocalMinutes(s.slotStart, slotResp.timezone) === targetMins,
      );
    }
  }

  // If no open slots on that day / time preference
  if (allOpen.length === 0) {
    const alternatives = await findAlternativeSlots(
      selectedDoctor.id,
      todayStr,
      slotResp.timezone,
      actor?.sub,
      visitDate,
    );
    const msg = pick(locale, {
      en: `No open slots are available for ${selectedDoctor.name} on ${formatDateShort(visitDate, language)} (doctor may be off, on holiday, or fully booked). Here are alternative dates:`,
      te: `${formatDateShort(visitDate, language)}న ${selectedDoctor.name} కోసం ఖాళీ స్లాట్‌లు లేవు. ప్రత్యామ్నాయ స్లాట్‌లు ఇవి:`,
      hi: `${formatDateShort(visitDate, language)} को ${selectedDoctor.name} के लिए कोई खाली स्लॉट नहीं है। नीचे वैकल्पिक स्लॉट हैं:`,
    });
    const out = emptyResponse(intent, language, msg, {
      clinicId: selectedDoctor.clinicId,
      doctorId: selectedDoctor.id,
      serviceId: selectedService?.id ?? null,
      visitDate: null,
      timePreference,
      exactTime: null,
      lastIntent: intent,
      lastLanguage: language,
      awaitingField: 'date',
    });
    out.doctors = [selectedDoctor];
    out.services = clinicServices;
    out.alternativeSlots = alternatives;
    return withDisclaimer(out);
  }

  // If user asked for a specific time that isn't open, show nearby slots
  if (exactTime && !exactMatchedSlot) {
    const nearby = (filteredSlots.length > 0 ? filteredSlots : allOpen).slice(0, 6);
    const msg = pick(locale, {
      en: `No open slot at ${exactTime} for ${selectedDoctor.name} on ${formatDateShort(visitDate, language)}. Here are the closest available slots:`,
      te: `${formatDateShort(visitDate, language)}న ${exactTime}కి ${selectedDoctor.name} స్లాట్ అందుబాటులో లేదు. సమీప ఖాళీ స్లాట్‌లు ఇవి:`,
      hi: `${formatDateShort(visitDate, language)} को ${exactTime} पर ${selectedDoctor.name} का स्लॉट खाली नहीं है। पास के उपलब्ध स्लॉट नीचे हैं:`,
    });
    const out = emptyResponse(intent, language, msg, {
      clinicId: selectedDoctor.clinicId,
      doctorId: selectedDoctor.id,
      serviceId: selectedService?.id ?? null,
      visitDate,
      timePreference,
      exactTime: null,
      lastIntent: intent,
      lastLanguage: language,
      awaitingField: 'slot',
    });
    out.doctors = [selectedDoctor];
    out.services = clinicServices;
    out.slots = nearby;
    out.alternativeSlots = nearby;
    return withDisclaimer(out);
  }

  // If user asked to book an exact available slot, prepare confirmation card directly (still requires explicit Confirm tap!)
  if (intent === 'book' && exactMatchedSlot) {
    let patientName = 'Guest (Sign in required)';
    if (actor && actor.role === 'patient') {
      const p = await prisma.user.findUnique({ where: { id: actor.sub }, select: { name: true } });
      patientName = p?.name ?? 'Patient';
    }
    const msg =
      actor && actor.role === 'patient'
        ? pick(locale, {
            en: `I found ${formatSlotShort(exactMatchedSlot.slotStart, slotResp.timezone, language)} with ${selectedDoctor.name} on ${formatDateShort(visitDate, language)}. Please review and tap Confirm to book.`,
            te: `${formatDateShort(visitDate, language)}న ${selectedDoctor.name} కోసం ${formatSlotShort(exactMatchedSlot.slotStart, slotResp.timezone, language)} స్లాట్ ఉంది. బుక్ చేయడానికి నిర్ధారించండి.`,
            hi: `${formatDateShort(visitDate, language)} को ${selectedDoctor.name} के लिए ${formatSlotShort(exactMatchedSlot.slotStart, slotResp.timezone, language)} स्लॉट उपलब्ध है। बुक करने के लिए पुष्टि करें।`,
          })
        : pick(locale, {
            en: `Slot ${formatSlotShort(exactMatchedSlot.slotStart, slotResp.timezone, language)} with ${selectedDoctor.name} is open. Please sign in to confirm your booking.`,
            te: `${selectedDoctor.name} వద్ద ${formatSlotShort(exactMatchedSlot.slotStart, slotResp.timezone, language)} స్లాట్ ఖాళీగా ఉంది. బుకింగ్ నిర్ధారించడానికి దయచేసి సైన్ ఇన్ చేయండి.`,
            hi: `${selectedDoctor.name} के पास ${formatSlotShort(exactMatchedSlot.slotStart, slotResp.timezone, language)} स्लॉट उपलब्ध है। पुष्टि के लिए कृपया साइन इन करें।`,
          });
    const out = emptyResponse(intent, language, msg, {
      clinicId: selectedDoctor.clinicId,
      doctorId: selectedDoctor.id,
      serviceId: selectedService?.id ?? null,
      visitDate,
      timePreference,
      exactTime,
      selectedSlotStart: exactMatchedSlot.slotStart,
      pendingAction: 'book',
      lastIntent: intent,
      lastLanguage: language,
      awaitingField: null,
    });
    out.needsAuth = !actor || actor.role !== 'patient';
    out.doctors = [selectedDoctor];
    out.services = clinicServices;
    out.slots = allOpen.slice(0, 8);
    out.confirmation = {
      action: 'book',
      idempotencyKey: crypto.randomUUID(),
      clinic: {
        id: selectedDoctor.clinicId,
        name: selectedClinic?.name ?? selectedDoctor.clinicName,
        timezone: slotResp.timezone,
      },
      doctor: {
        id: selectedDoctor.id,
        name: selectedDoctor.name,
        specialization: selectedDoctor.specialization,
        roomLabel: selectedDoctor.roomLabel,
      },
      service: selectedService
        ? {
            id: selectedService.id,
            name: selectedService.name,
            durationMinutes: selectedService.durationMinutes,
          }
        : null,
      date: visitDate,
      slotStart: exactMatchedSlot.slotStart,
      slotEnd: exactMatchedSlot.slotEnd,
      tokenNo: exactMatchedSlot.tokenNo,
      patientName,
      cutoffOk: true,
    };
    return withDisclaimer(out);
  }

  // Show filtered slots (or explain none in that time window and offer rest of day!)
  if (filteredSlots.length === 0) {
    const out = emptyResponse(
      intent,
      language,
      pick(locale, {
        en: `No ${timePreference} slots are open for ${selectedDoctor.name} on ${formatDateShort(visitDate, language)}. Here are other open slots the same day:`,
        te: `${formatDateShort(visitDate, language)}న ${selectedDoctor.name} కోసం ${timePreference} స్లాట్‌లు లేవు. అదే రోజు ఇతర ఖాళీ స్లాట్‌లు ఇవి:`,
        hi: `${formatDateShort(visitDate, language)} को ${selectedDoctor.name} के लिए ${timePreference} के स्लॉट खाली नहीं हैं। उसी दिन के अन्य उपलब्ध स्लॉट नीचे हैं:`,
      }),
      {
        clinicId: selectedDoctor.clinicId,
        doctorId: selectedDoctor.id,
        serviceId: selectedService?.id ?? null,
        visitDate,
        timePreference: 'any',
        exactTime: null,
        lastIntent: intent,
        lastLanguage: language,
        awaitingField: 'slot',
      },
    );
    out.doctors = [selectedDoctor];
    out.services = clinicServices;
    out.slots = allOpen.slice(0, 8);
    out.alternativeSlots = allOpen.slice(0, 6);
    return withDisclaimer(out);
  }

  const out = emptyResponse(
    intent,
    language,
    formatSlotReplyText(locale, selectedDoctor.name, visitDate, filteredSlots, language),
    {
      clinicId: selectedDoctor.clinicId,
      doctorId: selectedDoctor.id,
      serviceId: selectedService?.id ?? null,
      visitDate,
      timePreference,
      exactTime,
      lastIntent: intent,
      lastLanguage: language,
      awaitingField: 'slot',
    },
  );
  out.doctors = [selectedDoctor];
  out.services = clinicServices;
  out.slots = filteredSlots.slice(0, 12);
  return withDisclaimer(out);
}
