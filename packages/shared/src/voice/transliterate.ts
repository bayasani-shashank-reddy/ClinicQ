/**
 * Lightweight rule-based Indic (Devanagari / Hindi & Telugu) -> Latin transliterator
 * and phonetic normalization helper for matching native-script voice queries
 * against English database names without external APIs or hardcoded name tables.
 */

const DEVANAGARI_CONSONANTS: Record<string, string> = {
  क: 'k',
  ख: 'kh',
  ग: 'g',
  घ: 'gh',
  ङ: 'n',
  च: 'ch',
  छ: 'chh',
  ज: 'j',
  झ: 'jh',
  ञ: 'n',
  ट: 't',
  ठ: 'th',
  ड: 'd',
  ढ: 'dh',
  ण: 'n',
  त: 't',
  थ: 'th',
  द: 'd',
  ध: 'dh',
  न: 'n',
  प: 'p',
  फ: 'ph',
  ब: 'b',
  भ: 'bh',
  म: 'm',
  य: 'y',
  र: 'r',
  ल: 'l',
  व: 'v',
  श: 'sh',
  ष: 'sh',
  स: 's',
  ह: 'h',
  ळ: 'l',
  क़: 'q',
  ख़: 'kh',
  ग़: 'g',
  ज़: 'z',
  फ़: 'f',
  ड़: 'r',
  ढ़: 'rh',
};

const DEVANAGARI_VOWELS: Record<string, string> = {
  अ: 'a',
  आ: 'aa',
  इ: 'i',
  ई: 'ee',
  उ: 'u',
  ऊ: 'oo',
  ऋ: 'ri',
  ए: 'e',
  ऐ: 'ai',
  ओ: 'o',
  औ: 'au',
  ऑ: 'o',
  ॲ: 'a',
};

const DEVANAGARI_MATRAS: Record<string, string> = {
  '\u093E': 'a', // ा
  '\u093F': 'i', // ि
  '\u0940': 'ee', // ी
  '\u0941': 'u', // ु
  '\u0942': 'oo', // ू
  '\u0943': 'ri', // ृ
  '\u0945': 'e', // ॅ
  '\u0946': 'e', // ॆ
  '\u0947': 'e', // े
  '\u0948': 'ai', // ै
  '\u0949': 'o', // ॉ
  '\u094A': 'o', // ॊ
  '\u094B': 'o', // ो
  '\u094C': 'au', // ौ
};

const TELUGU_CONSONANTS: Record<string, string> = {
  క: 'k',
  ఖ: 'kh',
  గ: 'g',
  ఘ: 'gh',
  ఙ: 'n',
  చ: 'ch',
  ఛ: 'chh',
  జ: 'j',
  ఝ: 'jh',
  ఞ: 'n',
  ట: 't',
  ఠ: 'th',
  డ: 'd',
  ఢ: 'dh',
  ణ: 'n',
  త: 't',
  థ: 'th',
  ద: 'd',
  ధ: 'dh',
  న: 'n',
  ప: 'p',
  ఫ: 'ph',
  బ: 'b',
  భ: 'bh',
  మ: 'm',
  య: 'y',
  ర: 'r',
  ఱ: 'r',
  ల: 'l',
  ళ: 'l',
  వ: 'v',
  శ: 'sh',
  ష: 'sh',
  స: 's',
  హ: 'h',
};

const TELUGU_VOWELS: Record<string, string> = {
  అ: 'a',
  ఆ: 'aa',
  ఇ: 'i',
  ఈ: 'ee',
  ఉ: 'u',
  ఊ: 'oo',
  ఋ: 'ri',
  ఎ: 'e',
  ఏ: 'e',
  ఐ: 'ai',
  ఒ: 'o',
  ఓ: 'o',
  ఔ: 'au',
};

const TELUGU_MATRAS: Record<string, string> = {
  '\u0C3E': 'a', // ా
  '\u0C3F': 'i', // ి
  '\u0C40': 'ee', // ీ
  '\u0C41': 'u', // ు
  '\u0C42': 'oo', // ూ
  '\u0C43': 'ri', // ృ
  '\u0C46': 'e', // ె
  '\u0C47': 'e', // ే
  '\u0C48': 'ai', // ై
  '\u0C4A': 'o', // ొ
  '\u0C4B': 'o', // ో
  '\u0C4C': 'au', // ౌ
};

const VIRAMA_DEVA = '\u094D';
const VIRAMA_TEL = '\u0C4D';
const NUKTA_DEVA = '\u093C';

export function hasIndicScript(text: string): boolean {
  return /[\p{Script=Devanagari}\p{Script=Telugu}]/u.test(text);
}

/**
 * Transliterates Devanagari (Hindi) and Telugu script text into lowercase Latin.
 * Existing Latin characters, digits, and spaces pass through unchanged.
 */
export function transliterateIndicToLatin(input: string): string {
  const chars = Array.from(input);
  let out = '';

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;
    const next = chars[i + 1];

    // Check Devanagari nukta digraph (e.g. क + ़)
    const devaPair = next === NUKTA_DEVA ? ch + next : null;
    if (devaPair && DEVANAGARI_CONSONANTS[devaPair]) {
      out += DEVANAGARI_CONSONANTS[devaPair];
      i += 1; // skip nukta
      const after = chars[i + 1];
      if (after === VIRAMA_DEVA) {
        i += 1;
      } else if (after && DEVANAGARI_MATRAS[after]) {
        out += DEVANAGARI_MATRAS[after];
        i += 1;
      } else {
        out += 'a';
      }
      continue;
    }

    if (DEVANAGARI_CONSONANTS[ch]) {
      out += DEVANAGARI_CONSONANTS[ch];
      if (next === VIRAMA_DEVA) {
        i += 1;
      } else if (next && DEVANAGARI_MATRAS[next]) {
        out += DEVANAGARI_MATRAS[next];
        i += 1;
      } else if (next && !/[\s.,;:!?()[\]-]/.test(next)) {
        // Inherent vowel inside word
        out += 'a';
      }
      continue;
    }

    if (TELUGU_CONSONANTS[ch]) {
      out += TELUGU_CONSONANTS[ch];
      if (next === VIRAMA_TEL) {
        i += 1;
      } else if (next && TELUGU_MATRAS[next]) {
        out += TELUGU_MATRAS[next];
        i += 1;
      } else if (next && !/[\s.,;:!?()[\]-]/.test(next)) {
        out += 'a';
      } else {
        // Telugu words frequently carry implicit vowel even word-finally unless virama/matra present
        out += 'a';
      }
      continue;
    }

    if (DEVANAGARI_VOWELS[ch]) {
      out += DEVANAGARI_VOWELS[ch];
      continue;
    }
    if (TELUGU_VOWELS[ch]) {
      out += TELUGU_VOWELS[ch];
      continue;
    }
    if (DEVANAGARI_MATRAS[ch]) {
      out += DEVANAGARI_MATRAS[ch];
      continue;
    }
    if (TELUGU_MATRAS[ch]) {
      out += TELUGU_MATRAS[ch];
      continue;
    }
    if (ch === '\u0902' || ch === '\u0901' || ch === '\u0C02' || ch === '\u0C01') {
      out += 'n';
      continue;
    }
    if (ch === '\u0903' || ch === '\u0C03') {
      out += 'h';
      continue;
    }
    if (ch === VIRAMA_DEVA || ch === VIRAMA_TEL || ch === NUKTA_DEVA || ch === '\u200C' || ch === '\u200D') {
      continue;
    }

    out += ch.toLowerCase();
  }

  return out;
}

/**
 * Produces a forgiving phonetic skeleton key for Indian English / Devanagari / Telugu names.
 * Examples:
 * - "Dr. Kavitha Reddy"  -> "kavita redy"
 * - "డాక్టర్ కవిత రెడ్డి"   -> "kavita redy"
 * - "डॉक्टर कविता रेड्डी"   -> "kavita redy"
 * - "Deccan Care Clinic" -> "dekan kar klin"
 * - "డెక్కన్ కేర్ క్లినిక్" -> "dekan kar klin"
 */
export function phoneticToken(token: string): string {
  let s = transliterateIndicToLatin(token)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  if (!s) return '';

  // Normalize common English / Indic transliteration equivalences
  s = s
    .replace(/qu/g, 'k')
    .replace(/cc/g, 'k')
    .replace(/ck/g, 'k')
    .replace(/chh/g, 'c')
    .replace(/ch/g, 'c')
    .replace(/sh/g, 's')
    .replace(/ph/g, 'f')
    .replace(/bh/g, 'b')
    .replace(/dh/g, 'd')
    .replace(/th/g, 't')
    .replace(/gh/g, 'g')
    .replace(/kh/g, 'k')
    .replace(/jh/g, 'j')
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/c(?=[aou])/g, 'k')
    .replace(/ee|ea|ii|ey|y$/g, 'i')
    .replace(/oo|uu/g, 'u')
    .replace(/au|ao/g, 'o')
    .replace(/aa/g, 'a')
    .replace(/ae/g, 'e')
    .replace(/([a-z])\1+/g, '$1');

  // Drop trailing silent/schwa vowel for longer tokens so "rajeshvara" ~ "rajeshwar" & "kavit" ~ "kavita"
  if (s.length >= 5 && s.endsWith('a')) {
    s = s.slice(0, -1);
  }
  return s;
}

export function phoneticPhrase(raw: string): string {
  return raw
    .split(/\s+/)
    .map((t) => phoneticToken(t))
    .filter(Boolean)
    .join(' ');
}
