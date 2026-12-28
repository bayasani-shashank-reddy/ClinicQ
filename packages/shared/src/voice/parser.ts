import type {
  ParsedVoiceIntent,
  TimePreference,
  VoiceDateError,
  VoiceIntent,
  VoiceLanguage,
} from '../schemas/voice.schema.js';

export interface VoiceIntentParser {
  parse(text: string, language?: VoiceLanguage, now?: Date): ParsedVoiceIntent;
}

const KOLKATA_TZ = 'Asia/Kolkata';

const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const WEEKDAY_TOKENS: Array<{ weekday: number; patterns: string[] }> = [
  { weekday: 0, patterns: ['sunday', 'sun', 'रविवार', 'रवि', 'ravivar', 'itvar', 'ఆదివారం', 'aadivaram'] },
  { weekday: 1, patterns: ['monday', 'mon', 'सोमवार', 'somvar', 'సోమవారం', 'somavaram'] },
  { weekday: 2, patterns: ['tuesday', 'tue', 'मंगलवार', 'mangalvar', 'మంగళవారం', 'mangalavaram'] },
  { weekday: 3, patterns: ['wednesday', 'wed', 'बुधवार', 'budhvar', 'బుధవారం', 'budhavaram'] },
  { weekday: 4, patterns: ['thursday', 'thu', 'गुरुवार', 'बृहस्पतिवार', 'guruvar', 'గురువారం', 'guruvaram'] },
  { weekday: 5, patterns: ['friday', 'fri', 'शुक्रवार', 'shukravar', 'శుక్రవారం', 'sukravaram'] },
  { weekday: 6, patterns: ['saturday', 'sat', 'शनिवार', 'shanivar', 'శనివారం', 'sanivaram'] },
];

const SPECIALIZATION_SYNONYMS: Array<{ canonical: string; patterns: string[] }> = [
  {
    canonical: 'General Physician',
    patterns: [
      'general physician',
      'general doctor',
      'general medicine',
      'gp',
      'family doctor',
      'physician',
      'normal doctor',
      'fever doctor',
      'genaral doctor',
      'सामान्य चिकित्सक',
      'फिजिशियन',
      'సాధారణ వైద్యుడు',
      'జనరల్ ఫిజీషియన్',
      'సాధారణ డాక్టర్',
    ],
  },
  {
    canonical: 'Paediatrician',
    patterns: [
      'paediatrician',
      'pediatrician',
      'paediatric',
      'pediatric',
      'child specialist',
      'child doctor',
      'kids doctor',
      'children doctor',
      'baby doctor',
      'बच्चों के डॉक्टर',
      'बच्चे का डॉक्टर',
      'बाल रोग',
      'bachon ke doctor',
      'bacchon ke doctor',
      'పిల్లల డాక్టర్',
      'పిల్లల వైద్యుడు',
      'pillala doctor',
    ],
  },
  {
    canonical: 'Dentist',
    patterns: [
      'dentist',
      'dental',
      'tooth doctor',
      'teeth doctor',
      'teeth',
      'दंत चिकित्सक',
      'दांत के डॉक्टर',
      'दांत',
      'dant doctor',
      'daant doctor',
      'దంత వైద్యుడు',
      'పంటి డాక్టర్',
      'panti doctor',
      'dental doctor',
    ],
  },
  {
    canonical: 'Cardiologist',
    patterns: [
      'cardiologist',
      'cardiology',
      'heart specialist',
      'heart doctor',
      'हृदय रोग',
      'दिल के डॉक्टर',
      'గుండె డాక్టర్',
    ],
  },
  {
    canonical: 'Dermatologist',
    patterns: [
      'dermatologist',
      'dermatology',
      'skin specialist',
      'skin doctor',
      'त्वचा रोग',
      'చర్మ డాక్టర్',
    ],
  },
  {
    canonical: 'Orthopaedic',
    patterns: [
      'orthopaedic',
      'orthopedic',
      'bone doctor',
      'joint doctor',
      'हड्डी',
      'ఎముకల డాక్టర్',
    ],
  },
  {
    canonical: 'ENT',
    patterns: ['ent specialist', 'ent doctor', 'ear nose throat', 'कान नाक गला', 'చెవి ముక్కు గొంతు'],
  },
];

const SERVICE_SYNONYMS: Array<{ canonical: string; patterns: string[] }> = [
  {
    canonical: 'General OPD Consultation',
    patterns: [
      'general opd',
      'opd consultation',
      'general consultation',
      'regular checkup',
      'checkup',
      'సాధారణ కన్సల్టేషన్',
      'सामान्य परामर्श',
    ],
  },
  {
    canonical: 'Paediatric Well-Child Visit',
    patterns: ['well-child', 'well child', 'child checkup', 'vaccination check', 'పిల్లల చెకప్'],
  },
  {
    canonical: 'Dental Screening & Follow-up',
    patterns: [
      'dental screening',
      'dental checkup',
      'dental follow-up',
      'dental follow up',
      'tooth checkup',
      'దంత పరీక్ష',
      'दांत जांच',
    ],
  },
  {
    canonical: 'Follow-up',
    patterns: ['follow up', 'follow-up', 'review visit', 'revisit', 'ఫాలో అప్', 'फॉलो अप'],
  },
];

function formatDateKolkata(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: KOLKATA_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

function addDaysToDateStr(dateStr: string, days: number): string {
  const dt = new Date(`${dateStr}T00:00:00.000Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function weekdayOfDateStr(dateStr: string): number {
  return new Date(`${dateStr}T00:00:00.000Z`).getUTCDay();
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 2000 || year > 2100) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day
  );
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function containsAny(text: string, patterns: string[]): boolean {
  return patterns.some((p) => {
    if (/^[a-z0-9\s-]+$/i.test(p)) {
      const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(text);
    }
    return text.toLowerCase().includes(p.toLowerCase());
  });
}

function detectLanguage(text: string, fallback: VoiceLanguage): VoiceLanguage {
  if (/[\u0C00-\u0C7F]/.test(text)) return 'te-IN';
  if (/[\u0900-\u097F]/.test(text)) return 'hi-IN';

  // Common Romanized Telugu (Tanglish) markers
  const teLatin = [
    'repu',
    'eeroju',
    'ivvala',
    'ellundi',
    'ninna',
    'naaku',
    'naku',
    'kavali',
    'chupinchu',
    'chupiyandi',
    'chudandi',
    'raddhu',
    'raddhu cheyyi',
    'raddhu cheyandi',
    'marchu',
    'marchandi',
    'udayam',
    'madhyahnam',
    'sayantram',
    'gantalaku',
    'pillala',
    'panti',
    'daggara',
  ];
  if (containsAny(text, teLatin)) return 'te-IN';

  // Common Romanized Hindi (Hinglish) markers
  const hiLatin = [
    'mujhe',
    'chahiye',
    'karo',
    'karna',
    'karwa',
    'baje',
    'subah',
    'dopahar',
    'shaam',
    'kal',
    'aaj',
    'parso',
    'dikhayo',
    'dikhao',
    'batao',
    'mera',
    'meri',
    'mere',
    'badlo',
    'badalna',
    'bachon',
    'daant',
    'paas',
    'kitne',
    'aage',
    'radd',
  ];
  if (containsAny(text, hiLatin)) return 'hi-IN';

  return fallback;
}

function parseMedicalAdviceQuery(text: string): boolean {
  return containsAny(text, [
    'diagnose',
    'diagnosis',
    'which medicine',
    'what medicine',
    'prescribe',
    'prescription',
    'dosage',
    'tablet for',
    'pill for',
    'cure for',
    'should i take',
    'chest pain',
    'severe bleeding',
    'breathing difficulty',
    'emergency',
    'क्या दवा',
    'दवाई बताओ',
    'इलाज बताओ',
    'ఏ మందు',
    'మందు చెప్పండి',
    'ఏం మందు',
  ]);
}

function detectSensitiveSecret(text: string): boolean {
  if (/\b(?:otp|pin|password|passcode|cvv|mpin)\b/i.test(text) && /\d{4,}/.test(text)) {
    return true;
  }
  if (/(?:ओटीपी|पासवर्ड|ఓటీపీ|పాస్‌వర్డ్)/.test(text) && /\d{4,}/.test(text)) {
    return true;
  }
  return false;
}

function extractAppointmentRef(text: string): string | null {
  const match = text.match(/\b(CQ-[A-Z0-9]{4,12})\b/i);
  return match?.[1] ? match[1].toUpperCase() : null;
}

function detectTimePreference(text: string): TimePreference {
  if (
    containsAny(text, [
      'morning',
      'forenoon',
      'subah',
      'savere',
      'सुबह',
      'सवेरे',
      'प्रातः',
      'ఉదయం',
      'పొద్దున్న',
      'udayam',
      'poddunna',
      'mrng',
    ])
  ) {
    return 'morning';
  }
  if (
    containsAny(text, [
      'afternoon',
      'noon',
      'lunch',
      'dopahar',
      'दोपहर',
      'మధ్యాహ్నం',
      'madhyahnam',
      'aftn',
    ])
  ) {
    return 'afternoon';
  }
  if (
    containsAny(text, [
      'evening',
      'night',
      'shaam',
      'sham',
      'raat',
      'शाम',
      'रात',
      'सायं',
      'సాయంత్రం',
      'రాత్రి',
      'sayantram',
      'evng',
    ])
  ) {
    return 'evening';
  }
  return 'any';
}

function extractExactTime(text: string, timePref: TimePreference): string | null {
  // 1) Explicit HH:mm (am/pm optional) or H am/pm
  const amPmMatch = text.match(/\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)\b/i);
  if (amPmMatch) {
    let hour = Number(amPmMatch[1]);
    const min = Number(amPmMatch[2] ?? '0');
    const isPm = (amPmMatch[3] ?? '').toLowerCase().startsWith('p');
    if (isPm && hour < 12) hour += 12;
    if (!isPm && hour === 12) hour = 0;
    return `${pad2(hour)}:${pad2(min)}`;
  }

  // 2) 24-hour HH:mm
  const hhmmMatch = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (hhmmMatch) {
    let hour = Number(hhmmMatch[1]);
    const min = Number(hhmmMatch[2]);
    if (timePref === 'evening' && hour >= 1 && hour <= 10) hour += 12;
    if (timePref === 'afternoon' && hour >= 1 && hour <= 6) hour += 12;
    return `${pad2(hour)}:${pad2(min)}`;
  }

  // 3) Hindi/Telugu spoken hour: "10 बजे", "4 baje", "10 గంటలకు", "10 gantalaku"
  const regionalHourMatch = text.match(
    /(?:^|[^\d])(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(?:बजे|baje|bj|గంటలకు|గంటలకి|గంటలు|gantalaku|gantala|oclock|o'clock)/i,
  );
  if (regionalHourMatch) {
    let hour = Number(regionalHourMatch[1]);
    const min = Number(regionalHourMatch[2] ?? '0');
    if (timePref === 'evening' && hour >= 1 && hour <= 11) {
      hour += 12;
    } else if (timePref === 'afternoon' && hour >= 1 && hour <= 6) {
      hour += 12;
    } else if (timePref === 'any' && hour >= 1 && hour <= 7) {
      // Clinic daytime heuristic: 1..7 without morning/am usually means PM
      hour += 12;
    }
    return `${pad2(hour)}:${pad2(min)}`;
  }

  return null;
}

function extractDate(
  text: string,
  todayStr: string,
  intentHint: VoiceIntent,
): { dateText: string | null; date: string | null; dateError: VoiceDateError | null } {
  const lower = text.toLowerCase();

  // Explicit ISO YYYY-MM-DD
  const isoMatch = lower.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    if (!isValidCalendarDate(y, m, d)) {
      return { dateText: isoMatch[0], date: null, dateError: 'invalid' };
    }
    const iso = `${y}-${pad2(m)}-${pad2(d)}`;
    return { dateText: isoMatch[0], date: iso, dateError: iso < todayStr ? 'past' : null };
  }

  // Explicit DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = lower.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/);
  if (dmyMatch) {
    const d = Number(dmyMatch[1]);
    const m = Number(dmyMatch[2]);
    const y = Number(dmyMatch[3]);
    if (!isValidCalendarDate(y, m, d)) {
      return { dateText: dmyMatch[0], date: null, dateError: 'invalid' };
    }
    const iso = `${y}-${pad2(m)}-${pad2(d)}`;
    return { dateText: dmyMatch[0], date: iso, dateError: iso < todayStr ? 'past' : null };
  }

  // "29 Dec" / "31st February" / "Dec 29"
  const monthNamesRegex = Object.keys(MONTH_NAMES).join('|');
  const dMon = lower.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${monthNamesRegex})(?:\\s+(\\d{4}))?\\b`, 'i'));
  const monD = lower.match(new RegExp(`\\b(${monthNamesRegex})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`, 'i'));
  if (dMon || monD) {
    const day = Number(dMon ? dMon[1] : monD![2]);
    const monthName = (dMon ? dMon[2] : monD![1])!.toLowerCase();
    const month = MONTH_NAMES[monthName]!;
    const explicitYear = dMon ? dMon[3] : monD![3];
    const currentYear = Number(todayStr.slice(0, 4));
    const year = explicitYear ? Number(explicitYear) : currentYear;
    const raw = (dMon ?? monD)![0];

    if (!isValidCalendarDate(year, month, day)) {
      return { dateText: raw, date: null, dateError: 'invalid' };
    }
    let iso = `${year}-${pad2(month)}-${pad2(day)}`;
    // If no explicit year and the date is already more than 180 days ago (e.g. "5 Jan" spoken in Dec), roll to next year.
    if (!explicitYear && iso < todayStr) {
      const diffDays =
        (new Date(`${todayStr}T00:00:00.000Z`).getTime() -
          new Date(`${iso}T00:00:00.000Z`).getTime()) /
        86_400_000;
      if (diffDays > 180) {
        iso = `${year + 1}-${pad2(month)}-${pad2(day)}`;
      }
    }
    return { dateText: raw, date: iso, dateError: iso < todayStr ? 'past' : null };
  }

  // Relative phrases: day after tomorrow
  if (
    containsAny(text, ['day after tomorrow', 'overmorrow', 'परसों', 'parso', 'parson', 'ఎల్లుండి', 'ellundi'])
  ) {
    return { dateText: 'day after tomorrow', date: addDaysToDateStr(todayStr, 2), dateError: null };
  }

  // Yesterday (explicitly past)
  if (containsAny(text, ['yesterday', 'నిన్న', 'ninna', 'बीता कल'])) {
    return { dateText: 'yesterday', date: addDaysToDateStr(todayStr, -1), dateError: 'past' };
  }

  // Today
  if (
    containsAny(text, [
      'today',
      'tonight',
      'आज',
      'aaj',
      'ఈరోజు',
      'ఈ రోజు',
      'eeroju',
      'eroju',
      'ivvala',
      'ivala',
    ])
  ) {
    return { dateText: 'today', date: todayStr, dateError: null };
  }

  // Tomorrow / Hindi "kal" (past if history intent, otherwise tomorrow)
  if (containsAny(text, ['tomorrow', 'రేపు', 'repu', 'tmrw', 'tmr'])) {
    return { dateText: 'tomorrow', date: addDaysToDateStr(todayStr, 1), dateError: null };
  }
  if (containsAny(text, ['कल', 'kal'])) {
    if (intentHint === 'history' || containsAny(text, ['tha', 'the', 'थी', 'था', 'गया', 'pichla'])) {
      return { dateText: 'yesterday', date: addDaysToDateStr(todayStr, -1), dateError: 'past' };
    }
    return { dateText: 'tomorrow', date: addDaysToDateStr(todayStr, 1), dateError: null };
  }

  // Weekday names (next occurrence)
  const todayWd = weekdayOfDateStr(todayStr);
  for (const item of WEEKDAY_TOKENS) {
    if (containsAny(text, item.patterns)) {
      let delta = (item.weekday - todayWd + 7) % 7;
      if (delta === 0) delta = 7;
      return {
        dateText: item.patterns[0]!,
        date: addDaysToDateStr(todayStr, delta),
        dateError: null,
      };
    }
  }

  return { dateText: null, date: null, dateError: null };
}

function extractSpecialization(text: string): string | null {
  for (const entry of SPECIALIZATION_SYNONYMS) {
    if (containsAny(text, entry.patterns)) {
      return entry.canonical;
    }
  }
  return null;
}

function extractService(text: string): string | null {
  for (const entry of SERVICE_SYNONYMS) {
    if (containsAny(text, entry.patterns)) {
      return entry.canonical;
    }
  }
  return null;
}

function cleanTrailingStopWords(raw: string): string {
  return raw
    .replace(
      /\b(today|tomorrow|yesterday|day after tomorrow|morning|afternoon|evening|night|slot|slots|appointment|visit|please|pls|at|on|in|for|with|from|to|near|me|available|check|book|cancel|reschedule|subah|shaam|dopahar|kal|aaj|parso|repu|eeroju|ivvala|udayam|madhyahnam|sayantram|baje|gantalaku|am|pm)\b.*$/i,
      '',
    )
    .replace(
      /(?:ఈరోజు|రేపు|ఎల్లుండి|నిన్న|ఉదయం|మధ్యాహ్నం|సాయంత్రం|స్లాట్|అపాయింట్‌మెంట్|బుక్|గారితో|గారి|వద్ద|తో|కి|లో|आज|कल|परसों|सुबह|दोपहर|शाम|बजे|स्लॉट|अपॉइंटमेंट|बुक|के साथ|के|का|की|को|से|में).*$/,
      '',
    )
    .replace(/[.,?!;:"'()]+$/g, '')
    .trim();
}

function extractDoctorName(text: string): string | null {
  // Match explicit doctor title prefixes: "Dr. Rajeshwar Rao", "Dr Rajesh", "डॉ. राजेश", "డాక్టర్ రాజేశ్వర్", "డా. కవిత"
  const match = text.match(
    /(?:^|\s)(?:dr\.?|doctor|डॉ\.?|डॉक्टर|డా\.?|డాక్టర్)\s+([^\d,?!;]{2,45})/i,
  );
  if (!match?.[1]) return null;
  const cleaned = cleanTrailingStopWords(match[1]);
  if (!cleaned || cleaned.length < 2) return null;
  // Avoid returning generic words like "available" or "near" or "appointment"
  if (/^(list|near|nearby|available|slots?|me|in|at|for|kavali|chahiye)$/i.test(cleaned)) {
    return null;
  }
  // Ignore when the word after "doctor" is actually a specialization word ("doctor dentist")
  const asSpec = extractSpecialization(cleaned);
  if (asSpec && cleaned.split(/\s+/).length <= 2) {
    return null;
  }
  return cleaned;
}

function extractClinicAndArea(text: string): {
  clinic: string | null;
  area: string | null;
  nearMe: boolean;
} {
  const nearMe = containsAny(text, [
    'near me',
    'nearby',
    'nearest',
    'close to me',
    'around me',
    'mere paas',
    'mere pass',
    'paas mein',
    'मेरे पास',
    'नजदीक',
    'నా దగ్గర',
    'దగ్గరలో',
    'na daggara',
    'daggaralo',
  ]);

  let clinic: string | null = null;
  let area: string | null = null;

  // Explicit "<Name> Clinic" / "<Name> Hospital" / "<Name> Care" (English, Hindi, Telugu)
  const clinicMatch = text.match(
    /\b([A-Za-z][A-Za-z0-9\s-]{1,40}?\s+(?:clinic|care|hospital|polyclinic|centre|center))\b/i,
  );
  if (clinicMatch?.[1]) {
    const candidate = clinicMatch[1]
      .replace(/^(?:at|in|from|book|find|show|visit|search|the|a|an|me|for|my|near)\s+/i, '')
      .trim();
    if (
      candidate.length >= 4 &&
      !/^(?:a|the|my|any|nearest|nearby|good)\s+(?:clinic|hospital)$/i.test(candidate)
    ) {
      clinic = candidate;
    }
  }
  if (!clinic) {
    const indicClinicMatch = text.match(
      /([\p{Script=Devanagari}\p{Script=Telugu}\p{M}][\p{Script=Devanagari}\p{Script=Telugu}\p{M}\s-]{1,45}?(?:क्लिनिक|अस्पताल|हॉस्पिटल|క్లినిక్|ఆసుపత్రి|హాస్పిటల్))/u,
    );
    const indicCareMatch =
      indicClinicMatch ??
      text.match(
        /([\p{Script=Devanagari}\p{Script=Telugu}\p{M}][\p{Script=Devanagari}\p{Script=Telugu}\p{M}\s-]{1,45}?(?:केयर|కేర్))/u,
      );
    if (indicCareMatch?.[1]) {
      const cleaned = indicCareMatch[1]
        .replace(/^(?:मुझे|मेरा|मेरे|నాకు|నా|ఇక్కడ|यहाँ|पास)\s+/i, '')
        .trim();
      if (
        cleaned.length >= 3 &&
        !/^(?:क्लिनिक|अस्पताल|క్లినిక్|ఆసుపత్రి)$/.test(cleaned)
      ) {
        clinic = cleaned;
      }
    }
  }

  // Area phrase: "in Banjara Hills", "at Jubilee Hills", "area Madhapur"
  const areaMatch = text.match(
    /\b(?:in|at|around|near|area|locality)\s+([A-Za-z][A-Za-z\s-]{2,35})/i,
  );
  if (areaMatch?.[1]) {
    const candidate = cleanTrailingStopWords(areaMatch[1]);
    if (
      candidate.length >= 3 &&
      !/^(?:the|my|me|this|that|morning|afternoon|evening|clinic|hospital|time|queue|deccan care)$/i.test(
        candidate,
      ) &&
      (!clinic || !clinic.toLowerCase().includes(candidate.toLowerCase()))
    ) {
      area = candidate;
    }
  }

  // Check if user only typed a known location style suffix or explicit "deccan" without "clinic"
  if (!clinic && /\bdeccan(?:\s+care)?\b/i.test(text)) {
    clinic = 'Deccan Care';
  }

  return { clinic, area, nearMe };
}

function classifyIntent(
  text: string,
  hasDoctor: boolean,
  hasSpec: boolean,
  hasClinic: boolean,
  hasAreaOrNear: boolean,
  hasDateOrTime: boolean,
): { intent: VoiceIntent; confidence: number } {
  const lower = text.toLowerCase();

  // Check reschedule BEFORE cancel/book because phrases like "reschedule my appointment" share words
  if (
    containsAny(text, [
      'reschedule',
      're-schedule',
      'postpone',
      'prepone',
      'shift my',
      'move my',
      'change slot',
      'change my slot',
      'change time',
      'change my appointment',
      'date change',
      'बदल',
      'बदलो',
      'बदलना',
      'दूसरा समय',
      'time badlo',
      'slot badlo',
      'reschedule karo',
      'మార్చు',
      'మార్చండి',
      'సమయం మార్చు',
      'marchu',
      'marchandi',
    ])
  ) {
    return { intent: 'reschedule', confidence: 0.92 };
  }

  if (
    containsAny(text, [
      'cancel',
      'cancle',
      'delete appointment',
      'remove appointment',
      'drop my booking',
      'रद्द',
      'कैंसल',
      'cancel karo',
      'radd karo',
      'రద్దు',
      'క్యాన్సిల్',
      'raddhu',
      'cancel cheyyi',
      'cancel cheyandi',
    ])
  ) {
    return { intent: 'cancel', confidence: 0.92 };
  }

  if (
    containsAny(text, [
      'my token',
      'queue status',
      'live token',
      'live queue',
      'how many ahead',
      'patients ahead',
      'now serving',
      'my turn',
      'wait time',
      'waiting time',
      'current token',
      'token status',
      'mera token',
      'kitne log',
      'aage kitne',
      'मेरा टोकन',
      'कितने लोग',
      'कतार',
      'లైవ్ టోకెన్',
      'నా టోకెన్',
      'ఎంతమంది ముందు',
      'నా వంతు',
      'na token',
      'enthamandi mundu',
      'queue',
    ])
  ) {
    return { intent: 'queue_status', confidence: 0.9 };
  }

  if (
    containsAny(text, [
      'past appointments',
      'previous appointments',
      'appointment history',
      'visit history',
      'my history',
      'completed visits',
      'old bookings',
      'history',
      'पिछली विजिट',
      'पिछले अपॉइंटमेंट',
      'इतिहास',
      'pichle',
      'గత విజిట్లు',
      'పాత అపాయింట్‌మెంట్లు',
      'gatha',
      'paatha',
    ])
  ) {
    return { intent: 'history', confidence: 0.88 };
  }

  if (
    containsAny(text, [
      'upcoming',
      'my appointments',
      'my bookings',
      'my visits',
      'scheduled appointments',
      'next appointment',
      'when is my',
      'मेरी बुकिंग',
      'आगामी',
      'मेरे अपॉइंटमेंट',
      'mere appointment',
      'నా అపాయింట్‌మెంట్',
      'రాబోయే',
      'నా విజిట్లు',
      'na appointment',
      'na bookings',
    ])
  ) {
    return { intent: 'upcoming', confidence: 0.88 };
  }

  if (
    containsAny(text, [
      'book',
      'reserve',
      'schedule an',
      'need an appointment',
      'want an appointment',
      'take an appointment',
      'make an appointment',
      'fix an appointment',
      'see doctor',
      'visit doctor',
      'बुक',
      'अपॉइंटमेंट बुक',
      'अपॉइंटमेंट चाहिए',
      'appointment chahiye',
      'book karo',
      'book karna',
      'బుక్',
      'అపాయింట్‌మెంట్ కావాలి',
      'appointment kavali',
      'book cheyyi',
      'book cheyandi',
    ])
  ) {
    return { intent: 'book', confidence: 0.9 };
  }

  if (
    containsAny(text, [
      'slot',
      'slots',
      'available',
      'availability',
      'free time',
      'openings',
      'timing',
      'timings',
      'when is dr',
      'स्लॉट',
      'खाली समय',
      'उपलब्ध',
      'khali slot',
      'స్లాట్',
      'ఖాళీ సమయం',
      'అందుబాటులో',
      'khali',
    ])
  ) {
    return { intent: 'find_slots', confidence: 0.85 };
  }

  if (
    containsAny(text, [
      'clinic',
      'clinics',
      'hospital',
      'hospitals',
      'क्लिनिक',
      'अस्पताल',
      'క్లినిక్',
      'ఆసుపత్రి',
    ]) &&
    !hasDoctor
  ) {
    return { intent: 'search_clinics', confidence: 0.82 };
  }

  if (
    containsAny(text, [
      'doctors',
      'doctor',
      'specialist',
      'find doctor',
      'show doctor',
      'list doctor',
      'डॉक्टर',
      'వైద్యుడు',
      'డాక్టర్',
    ]) ||
    hasSpec ||
    hasDoctor
  ) {
    if (hasDateOrTime && (hasDoctor || hasSpec)) {
      return { intent: 'find_slots', confidence: 0.72 };
    }
    return { intent: 'search_doctors', confidence: 0.78 };
  }

  if (hasClinic || hasAreaOrNear) {
    return { intent: 'search_clinics', confidence: 0.72 };
  }

  // Fallback for bare appointment words
  if (lower.includes('appointment') || lower.includes('అపాయింట్') || lower.includes('अपॉइंटमेंट')) {
    return { intent: 'book', confidence: 0.6 };
  }

  return { intent: 'unknown', confidence: 0.2 };
}

export class RuleBasedVoiceIntentParser implements VoiceIntentParser {
  parse(rawText: string, language: VoiceLanguage = 'en-IN', now: Date = new Date()): ParsedVoiceIntent {
    const trimmed = rawText.trim().slice(0, 500);
    const detectedLanguage = detectLanguage(trimmed, language);
    const todayStr = formatDateKolkata(now);

    const containsSensitiveInput = detectSensitiveSecret(trimmed);
    const needsMedicalDisclaimer = parseMedicalAdviceQuery(trimmed);

    const appointmentRef = extractAppointmentRef(trimmed);
    const specialization = extractSpecialization(trimmed);
    const service = extractService(trimmed);
    const doctor = extractDoctorName(trimmed);
    const { clinic, area, nearMe } = extractClinicAndArea(trimmed);
    const timePreference = detectTimePreference(trimmed);
    const exactTime = extractExactTime(trimmed, timePreference);

    const hasDateOrTimeHint = timePreference !== 'any' || Boolean(exactTime);
    const preliminary = classifyIntent(
      trimmed,
      Boolean(doctor),
      Boolean(specialization),
      Boolean(clinic),
      Boolean(area || nearMe),
      hasDateOrTimeHint,
    );

    const { dateText, date, dateError } = extractDate(trimmed, todayStr, preliminary.intent);

    // If user asked for a specific slot/time with a doctor/spec, keep book/find_slots cleanly.
    const isAmbiguous =
      preliminary.intent === 'unknown' ||
      (preliminary.intent === 'book' && !doctor && !specialization && !clinic && !date) ||
      Boolean(dateError);

    return {
      intent: preliminary.intent,
      rawText: containsSensitiveInput ? '[REDACTED_SENSITIVE_INPUT]' : trimmed,
      language: detectedLanguage,
      entities: {
        clinic,
        doctor,
        specialization,
        service,
        dateText,
        date,
        dateError,
        timePreference,
        exactTime,
        area,
        nearMe,
        appointmentRef,
        language: detectedLanguage,
      },
      confidence: preliminary.confidence,
      needsMedicalDisclaimer,
      containsSensitiveInput,
      isAmbiguous,
    };
  }
}

export function createVoiceIntentParser(): VoiceIntentParser {
  return new RuleBasedVoiceIntentParser();
}
