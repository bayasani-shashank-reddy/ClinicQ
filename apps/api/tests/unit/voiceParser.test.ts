import { describe, expect, it } from 'vitest';
import { createVoiceIntentParser, voiceResolveRequestSchema } from '@clinicq/shared';

const parser = createVoiceIntentParser();
// Fixed reference timestamp: 2026-12-28 21:30 IST (16:00 UTC)
const NOW = new Date('2026-12-28T16:00:00.000Z');

describe('RuleBasedVoiceIntentParser (en-IN, te-IN, hi-IN)', () => {
  it('parses English booking commands with doctor, relative date, and time preference', () => {
    const res = parser.parse('Book Dr. Kavitha Reddy tomorrow morning at 10:30 AM', 'en-IN', NOW);
    expect(res.intent).toBe('book');
    expect(res.language).toBe('en-IN');
    expect(res.entities.doctor).toBe('Kavitha Reddy');
    expect(res.entities.date).toBe('2026-12-29');
    expect(res.entities.dateError).toBeNull();
    expect(res.entities.timePreference).toBe('morning');
    expect(res.entities.exactTime).toBe('10:30');
  });

  it('parses Telugu native script and Tanglish mixed speech commands', () => {
    const native = parser.parse('రేపు ఉదయం డాక్టర్ రాజేశ్వర్ రావు అపాయింట్‌మెంట్ బుక్ చేయండి', 'te-IN', NOW);
    expect(native.intent).toBe('book');
    expect(native.language).toBe('te-IN');
    expect(native.entities.date).toBe('2026-12-29');
    expect(native.entities.timePreference).toBe('morning');
    expect(native.entities.doctor).toBeTruthy();

    const tanglish = parser.parse('repu evening pillala doctor slot kavali', 'te-IN', NOW);
    expect(tanglish.intent).toBe('find_slots');
    expect(tanglish.language).toBe('te-IN');
    expect(tanglish.entities.date).toBe('2026-12-29');
    expect(tanglish.entities.timePreference).toBe('evening');
    expect(tanglish.entities.specialization).toBe('Paediatrician');
  });

  it('parses Hindi Devanagari and Hinglish mixed speech commands', () => {
    const native = parser.parse('कल सुबह 10 बजे डॉक्टर कविता रेड्डी के साथ अपॉइंटमेंट बुक करें', 'hi-IN', NOW);
    expect(native.intent).toBe('book');
    expect(native.language).toBe('hi-IN');
    expect(native.entities.date).toBe('2026-12-29');
    expect(native.entities.timePreference).toBe('morning');
    expect(native.entities.exactTime).toBe('10:00');

    const hinglish = parser.parse('kal shaam 4 baje dant doctor ke slots dikhao', 'hi-IN', NOW);
    expect(hinglish.intent).toBe('find_slots');
    expect(hinglish.language).toBe('hi-IN');
    expect(hinglish.entities.date).toBe('2026-12-29');
    expect(hinglish.entities.timePreference).toBe('evening');
    expect(hinglish.entities.exactTime).toBe('16:00');
    expect(hinglish.entities.specialization).toBe('Dentist');
  });

  it('rejects past and invalid calendar dates cleanly without silent rollover', () => {
    const past = parser.parse('Book tomorrow? No, yesterday at 10 AM', 'en-IN', NOW);
    expect(past.entities.dateError).toBe('past');

    const pastIso = parser.parse('Book Dr. Kavitha on 2026-12-20', 'en-IN', NOW);
    expect(pastIso.entities.dateError).toBe('past');
    expect(pastIso.entities.date).toBe('2026-12-20');

    const invalid = parser.parse('Find slots on 2026-02-30', 'en-IN', NOW);
    expect(invalid.entities.date).toBeNull();
    expect(invalid.entities.dateError).toBe('invalid');

    const invalidDmy = parser.parse('Book on 32/12/2026', 'en-IN', NOW);
    expect(invalidDmy.entities.date).toBeNull();
    expect(invalidDmy.entities.dateError).toBe('invalid');
  });

  it('detects all required intents accurately', () => {
    expect(parser.parse('Show clinics near me', 'en-IN', NOW).intent).toBe('search_clinics');
    expect(parser.parse('Show clinics near me', 'en-IN', NOW).entities.nearMe).toBe(true);
    expect(parser.parse('List doctors in Banjara Hills', 'en-IN', NOW).intent).toBe('search_doctors');
    expect(parser.parse('List doctors in Banjara Hills', 'en-IN', NOW).entities.area).toBe(
      'Banjara Hills',
    );
    expect(parser.parse('Show my upcoming appointments', 'en-IN', NOW).intent).toBe('upcoming');
    expect(parser.parse('Show my past appointments history', 'en-IN', NOW).intent).toBe('history');
    expect(parser.parse('What is my live token queue status', 'en-IN', NOW).intent).toBe('queue_status');
    expect(parser.parse('Cancel my appointment CQ-AB12CD', 'en-IN', NOW).intent).toBe('cancel');
    expect(parser.parse('Cancel my appointment CQ-AB12CD', 'en-IN', NOW).entities.appointmentRef).toBe(
      'CQ-AB12CD',
    );
    expect(parser.parse('Reschedule my appointment to tomorrow evening', 'en-IN', NOW).intent).toBe(
      'reschedule',
    );
    expect(parser.parse('Hello what is the weather', 'en-IN', NOW).intent).toBe('unknown');
  });

  it('flags non-EMR medical queries and redacts spoken OTPs/passwords', () => {
    const med = parser.parse('What medicine should I take for chest pain?', 'en-IN', NOW);
    expect(med.needsMedicalDisclaimer).toBe(true);

    const secret = parser.parse('My OTP is 482910', 'en-IN', NOW);
    expect(secret.containsSensitiveInput).toBe(true);
    expect(secret.rawText).toBe('[REDACTED_SENSITIVE_INPUT]');
  });

  it('validates API request schema strictly', () => {
    expect(voiceResolveRequestSchema.safeParse({}).success).toBe(false);
    expect(
      voiceResolveRequestSchema.safeParse({ text: 'Book tomorrow', language: 'en-IN' }).success,
    ).toBe(true);
    expect(
      voiceResolveRequestSchema.safeParse({ text: 'Hi', language: 'fr-FR' }).success,
    ).toBe(false);
  });

  it('extracts Telugu and Hindi script doctor and clinic names cleanly without trailing postpositions', () => {
    const hiDoc = parser.parse('कल सुबह 10 बजे डॉक्टर कविता रेड्डी के साथ अपॉइंटमेंट बुक करें', 'hi-IN', NOW);
    expect(hiDoc.entities.doctor).toBe('कविता रेड्डी');

    const teDoc = parser.parse('రేపు ఉదయం డాక్టర్ రాజేశ్వర్ రావు గారితో అపాయింట్‌మెంట్ బుక్ చేయండి', 'te-IN', NOW);
    expect(teDoc.entities.doctor).toBe('రాజేశ్వర్ రావు');

    const hiClinic = parser.parse('डेक्कन केयर क्लिनिक दिखाओ', 'hi-IN', NOW);
    expect(hiClinic.intent).toBe('search_clinics');
    expect(hiClinic.entities.clinic).toBe('डेक्कन केयर क्लिनिक');

    const teClinic = parser.parse('డెక్కన్ కేర్ క్లినిక్ చూపించు', 'te-IN', NOW);
    expect(teClinic.intent).toBe('search_clinics');
    expect(teClinic.entities.clinic).toBe('డెక్కన్ కేర్ క్లినిక్');
  });
});
