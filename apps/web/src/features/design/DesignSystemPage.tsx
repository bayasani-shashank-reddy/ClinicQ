import * as React from 'react';
import type { AppointmentStatus } from '@clinicq/shared';
import { Bell, Calendar, Clock, MapPin, Stethoscope } from 'lucide-react';
import { ClinicQLogo } from '@/components/brand/ClinicQLogo';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CardSkeleton, SlotGridSkeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { cn } from '@/lib/cn';

const SWATCHES = [
  { name: 'Medical Teal (Primary)', hex: '#0F766E', role: 'CTAs, active tabs, brand focus' },
  { name: 'Teal Soft', hex: '#CCFBF1', role: 'Selected chips, active badges' },
  { name: 'Canvas', hex: '#F8FAFC', role: 'App background surface' },
  { name: 'Card Surface', hex: '#FFFFFF', role: 'Cards, sheets, dialogs' },
  { name: 'Ink Primary', hex: '#0F172A', role: 'Headings & primary text' },
  { name: 'Ink Secondary', hex: '#475569', role: 'Metadata & supporting copy' },
];

const STATUSES: AppointmentStatus[] = [
  'booked',
  'checked_in',
  'in_consultation',
  'completed',
  'cancelled',
  'no_show',
];

const SAMPLE_SLOTS = [
  { time: '09:00 AM', token: 1, state: 'booked' as const },
  { time: '09:15 AM', token: 2, state: 'held' as const },
  { time: '09:30 AM', token: 3, state: 'available' as const },
  { time: '09:45 AM', token: 4, state: 'selected' as const },
  { time: '10:00 AM', token: 5, state: 'available' as const },
  { time: '10:15 AM', token: 6, state: 'past' as const },
];

export function DesignSystemPage() {
  const { showToast } = useToast();
  const [selectedSlot, setSelectedSlot] = React.useState('09:45 AM');

  return (
    <div className="min-h-screen bg-canvas px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-5xl space-y-8">
        <header className="flex flex-col gap-3 border-b border-border-subtle pb-6 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <ClinicQLogo size="lg" showTagline />
            <h1 className="mt-4 text-2xl font-bold tracking-tight text-ink-primary sm:text-3xl">
              ClinicQ Design System
            </h1>
            <p className="mt-1 text-base text-ink-secondary">
              Calm, trustworthy, WCAG AA clinical interface tokens for 375px mobile & 1280px staff
              screens.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => showToast('Appointment booked — Token #14', 'success')}>
              Preview Success Toast
            </Button>
            <Button
              variant="outline"
              onClick={() => showToast('That slot was just taken', 'error')}
            >
              Preview Error Toast
            </Button>
          </div>
        </header>

        {/* Colour Tokens */}
        <section aria-labelledby="ds-colors">
          <h2 id="ds-colors" className="text-xl font-bold text-ink-primary">
            1. Colour Tokens
          </h2>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {SWATCHES.map((s) => (
              <Card key={s.name} className="overflow-hidden">
                <div className="h-14 border-b border-border-subtle" style={{ background: s.hex }} />
                <CardContent className="p-4">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-ink-primary">{s.name}</span>
                    <code className="rounded bg-muted px-2 py-0.5 text-xs font-semibold text-ink-secondary">
                      {s.hex}
                    </code>
                  </div>
                  <p className="mt-1 text-sm text-ink-secondary">{s.role}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>

        {/* Typography & Status Badges */}
        <section className="grid gap-6 lg:grid-cols-2" aria-labelledby="ds-type">
          <Card>
            <CardHeader>
              <CardTitle id="ds-type">2. Typography Scale (Inter)</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-4xl font-extrabold tabular-nums text-ink-primary">Token #14</p>
              <p className="text-2xl font-bold text-ink-primary">H1 — Deccan Care Clinic</p>
              <p className="text-lg font-semibold text-ink-primary">H2 — Dr. Kavitha Reddy</p>
              <p className="text-base text-ink-primary">
                Body (16px minimum) — Patients arrive near their turn with clear wait ranges.
              </p>
              <p className="text-sm text-ink-secondary">
                Caption (14px) — General Physician · 15 min slot · Banjara Hills, Hyderabad
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>3. Appointment Status Badges (Icon + Label + Colour)</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2.5">
              {STATUSES.map((st) => (
                <StatusBadge key={st} status={st} />
              ))}
            </CardContent>
          </Card>
        </section>

        {/* Buttons & Form Controls */}
        <section className="grid gap-6 lg:grid-cols-2" aria-labelledby="ds-controls">
          <Card>
            <CardHeader>
              <CardTitle id="ds-controls">4. Touch-Friendly Buttons (min 48px)</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-3">
              <Button variant="primary">Call Next Patient</Button>
              <Button variant="secondary">Check In</Button>
              <Button variant="outline">Reschedule</Button>
              <Button variant="danger">No-Show</Button>
              <Button variant="primary" loading>
                Confirming
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>5. Labelled Form Inputs & Error State</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <Label htmlFor="ds-phone">Mobile number</Label>
                <Input id="ds-phone" className="mt-1.5" placeholder="98765 43210" />
              </div>
              <div>
                <Label htmlFor="ds-err">OTP with validation message</Label>
                <Input
                  id="ds-err"
                  hasError
                  className="mt-1.5"
                  defaultValue="12"
                  aria-describedby="ds-err-msg"
                />
                <p id="ds-err-msg" className="mt-1 text-sm font-medium text-[#B91C1C]">
                  OTP must be a 6-digit code
                </p>
              </div>
            </CardContent>
          </Card>
        </section>

        {/* Clinic Card & Slot Grid States */}
        <section className="grid gap-6 lg:grid-cols-2" aria-labelledby="ds-slots">
          <Card>
            <CardHeader>
              <CardTitle id="ds-slots">6. Clinic & Doctor Card</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="rounded-card border border-border-subtle p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-lg font-bold text-ink-primary">Dr. Kavitha Reddy</h3>
                    <p className="flex items-center gap-1.5 text-sm text-ink-secondary">
                      <Stethoscope className="h-4 w-4 text-brand" aria-hidden="true" />
                      General Physician · 15 min slot
                    </p>
                  </div>
                  <StatusBadge status="checked_in" />
                </div>
                <p className="mt-3 flex items-center gap-1.5 text-sm text-ink-secondary">
                  <MapPin className="h-4 w-4" aria-hidden="true" />
                  Deccan Care Clinic, Banjara Hills
                </p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>7. Slot Grid States</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {SAMPLE_SLOTS.map((slot) => {
                  const disabled = slot.state !== 'available' && slot.state !== 'selected';
                  const isSelected = selectedSlot === slot.time && !disabled;
                  return (
                    <button
                      key={slot.time}
                      type="button"
                      disabled={disabled}
                      onClick={() => setSelectedSlot(slot.time)}
                      className={cn(
                        'flex min-h-14 flex-col items-start justify-center rounded-input border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
                        isSelected && 'border-brand bg-brand-soft text-brand',
                        !isSelected &&
                          !disabled &&
                          'border-border-strong bg-surface hover:border-brand',
                        disabled && 'cursor-not-allowed border-border-subtle bg-muted opacity-55',
                      )}
                    >
                      <span className="text-sm font-bold tabular-nums">{slot.time}</span>
                      <span className="text-xs capitalize text-ink-secondary">
                        Token #{slot.token} · {isSelected ? 'selected' : slot.state}
                      </span>
                    </button>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        </section>

        {/* Live Token Card + Skeletons */}
        <section className="grid gap-6 lg:grid-cols-2" aria-labelledby="ds-token">
          <Card className="border-brand-border">
            <CardHeader>
              <CardTitle id="ds-token">8. Live Token Display Preview</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="animate-turn-near flex items-center gap-2 rounded-input border border-brand-border bg-brand-soft px-4 py-3 text-sm font-semibold text-brand">
                <Bell className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Your turn is near! Please proceed to the waiting area.</span>
              </div>
              <div className="grid grid-cols-3 gap-3 text-center">
                <div className="rounded-card bg-muted p-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                    Now Serving
                  </p>
                  <p className="mt-1 text-3xl font-extrabold tabular-nums text-ink-primary">12</p>
                </div>
                <div className="rounded-card border border-brand-border bg-brand-soft p-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-brand">
                    Your Token
                  </p>
                  <p className="mt-1 text-3xl font-extrabold tabular-nums text-brand">14</p>
                </div>
                <div className="rounded-card bg-muted p-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                    Ahead
                  </p>
                  <p className="mt-1 text-3xl font-extrabold tabular-nums text-ink-primary">2</p>
                </div>
              </div>
              <div className="flex items-center justify-between rounded-input bg-muted px-4 py-3 text-sm">
                <span className="flex items-center gap-1.5 font-medium text-ink-secondary">
                  <Clock className="h-4 w-4" aria-hidden="true" /> Estimated Wait
                </span>
                <span className="font-bold text-ink-primary">20 to 30 min</span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Calendar className="h-5 w-5 text-brand" aria-hidden="true" />
                9. Loading Skeletons
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <CardSkeleton />
              <SlotGridSkeleton />
            </CardContent>
          </Card>
        </section>
      </div>
    </div>
  );
}
