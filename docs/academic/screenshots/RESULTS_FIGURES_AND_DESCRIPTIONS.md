# ClinicQ — Chapter 6 Complete Results Figures & Descriptions (Laptop View)

All **25 application screens** were captured live in laptop desktop view (`1280px` width) and named sequentially by Chapter 6 figure number (`Figure_6.1.png` through `Figure_6.25.png`). Below, **Part 1** presents the complete academic figure descriptions first, and **Part 2** lists all screenshot files at the end.

---

## Part 1: Results Figure Descriptions

### Figure 6.1: ClinicQ Design System Interface

Description:

Figure 6.1 shows the laptop view of the ClinicQ Design System showcase. It establishes the unified visual language across nine organized panels: colour palette tokens (Medical Teal primary accents, Teal Soft highlights, neutral Canvas and Card surfaces, and primary/secondary ink contrast), typography hierarchy from token headings to clinical metadata, icon-plus-label appointment status badges, touch-friendly action buttons, labelled form inputs with inline validation error states, standardized clinic and doctor summary cards, slot grid availability states, a live queue token preview card, and loading skeleton placeholders. Two toast preview controls in the header validate system notifications across wide screens.

### Figure 6.2: Patient Mobile OTP Sign-In Screen

Description:

Figure 6.2 displays the Patient Sign In screen rendered in laptop view, serving as the passwordless entry point for patients. At the top right, a language selector permits instant switching between English, Telugu, and Hindi interfaces. Beneath the ClinicQ emblem and tagline ("Calm, predictable clinic visits"), a centered card prompts the patient to enter their mobile number and trigger a 6-digit one-time password using the Send OTP button. Secondary navigation links beneath the button allow visitors to explore clinics and open slots before signing in, or switch directly to the staff sign-in portal.

### Figure 6.3: Patient OTP Code Verification Screen

Description:

Figure 6.3 illustrates the second step of the patient authentication workflow after submitting a mobile number. The screen displays the normalized mobile number with a quick option to edit it, followed by an input box for the 6-digit OTP verification code, a primary Verify & Continue button, and an active resend cooldown timer ("Resend OTP in 30s"). This view confirms clear verification feedback and guided timing safeguards during login.

### Figure 6.4: Patient Registration and DPDP Privacy Consent Screen

Description:

Figure 6.4 presents the first-time patient onboarding step displayed during initial verification. Alongside the entered OTP, a highlighted First-time setup box prompts new patients to enter their full name and explicitly accept the platform privacy consent statement under India's Digital Personal Data Protection (DPDP) Act—clarifying that only name, phone number, and appointment times are stored without medical records—before completing account activation.

### Figure 6.5: Clinic Discovery and Selection Screen

Description:

Figure 6.5 shows the Clinic Discovery screen ("Choose a clinic") formatted in laptop view with a persistent top header providing language switching, notification center access, privacy controls, and session sign-out, paired with a bottom navigation bar connecting Book, My Visits, and Live Token. Available clinics—such as Deccan Care Clinic—appear as clean selection cards showing their full street address and contact telephone number.

### Figure 6.6: Doctor Directory and Consultation Profile Selection Screen

Description:

Figure 6.6 depicts the Doctor Selection screen ("Choose a doctor") shown after selecting a clinic. Underneath the clinic title and a clear Back navigation button, each practitioner card displays the doctor's name, specialty badge (Dentist, General Physician, or Paediatrician), and standard consultation slot duration (15-minute or 20-minute slots) so patients can select a doctor and view real-time availability.

### Figure 6.7: Appointment Date Selection, Slot Availability Grid, and Waitlist Screen

Description:

Figure 6.7 illustrates the Appointment Slot Picker screen for a selected specialist in laptop view. Patients can pick a consultation service type from the Consultation Type selector, move across a 7-day horizontal date strip, or refresh live availability. Available slots are grouped clearly into Morning, Afternoon, and Evening periods displaying times, sequential token numbers, and open counts, while automatically highlighting recommended openings with a prominent "BEST" badge. An embedded "Need a different opening?" panel at the bottom allows patients to click Join Waitlist when their preferred time is full.

### Figure 6.8: Appointment Booking Confirmation Dialog

Description:

Figure 6.8 presents the interactive confirmation dialog displayed immediately after a patient selects an open slot. The background slot grid dims cleanly while the centered dialog summarizes the clinic name, doctor name, selected date and consultation time, and the expected token number (#4), giving the patient explicit Cancel and Confirm Booking controls before finalizing the reservation.

### Figure 6.9: Confirmed Appointment Token Card and QR Appointment Pass

Description:

Figure 6.9 shows the Appointment Confirmation screen generated immediately after booking completes. It highlights the assigned token number (#1), doctor name, and scheduled visit time, followed by an embedded QR Appointment Pass panel displaying a unique alphanumeric booking code, a high-contrast scannable QR matrix, its valid time window, and utility actions to copy the pass token, download the QR pass image, or print a physical ticket. Action buttons below let patients jump to Watch Live Token, download an `.ics` calendar entry, or book another visit.

### Figure 6.10: Live Queue Tracker Screen Prior to Consultation

Description:

Figure 6.10 demonstrates the Live Queue Tracker screen while a booked patient awaits consultation. A live connectivity badge confirms active real-time tracking, and a highlighted banner alerts the patient when their turn is near. Inside the tracking card, the assigned doctor and consultation room label (Room 102) appear alongside the status badge (Booked), progress indicator, counters for Now Serving, Your Token, and Patients Ahead, an estimated wait notice, and a "Screen kept awake" indicator.

### Figure 6.11: Live Queue Tracker Screen During Active Consultation

Description:

Figure 6.11 captures the Live Queue Tracker screen immediately after the doctor calls the patient into the consultation room. The interface reflects the live state transition to "In Consultation", updates the progress bar dynamically without requiring manual browser refreshes, increments the Now Serving counter to #1, and keeps consultation details synchronized throughout the visit.

### Figure 6.12: Patient Visit History and Post-Consultation Feedback Screen

Description:

Figure 6.12 shows the patient's "My Visits" management view separated into Upcoming and Past visit sections. Active appointments summarize the token number, clinician, specialty, clinic name, scheduled time, and current status badge, while providing direct one-click controls to Watch Live Token, reopen the QR Pass, or download an `.ics` calendar reminder.

### Figure 6.13: Patient Notification Center, Quiet Hours, and Privacy Controls Screen

Description:

Figure 6.13 depicts the Notifications & Profile screen where patients configure notification preferences and exercise data privacy rights. The top section allows editing profile name, preferred language (English, Telugu, or Hindi), quiet-hour start/end boundaries, and notification opt-out preferences, plus a header Export My Data button. Below, the Notification Delivery History panel displays sent alerts (such as appointment confirmations and turn-near notifications), and an Active Sessions panel allows patients to inspect and revoke active login sessions across devices.

### Figure 6.14: Privacy-Safe Waiting Room TV Display Board

Description:

Figure 6.14 presents the wide-format Waiting Room TV Display Board in a high-contrast dark theme tailored for clinic lobby displays. The top bar identifies the clinic, includes an audio voice-announcement toggle, displays current time, and confirms live connection status. Dedicated columns show each practitioner's name, specialty, room number (Room 103, Room 101, Room 102), and active "NOW SERVING" token numbers (#2 and #1), while the footer confirms that only token numbers are shown to protect patient privacy.

### Figure 6.15: Staff, Doctor, and Administrator Portal Sign-In Screen

Description:

Figure 6.15 illustrates the Staff & Doctor Sign In screen used by clinic receptionists, doctors, clinic administrators, and platform administrators. It provides multilingual toggles and a clean credential card accepting work email and password, along with a direct link back to patient mobile OTP sign-in.

### Figure 6.16: Receptionist Clinical Queue Management Board

Description:

Figure 6.16 displays the desktop Clinic Queue Board logged in as a receptionist. A sidebar provides role context, navigation links, and sign-out controls, while top action buttons expose QR Check-In, Add Walk-In, Timeline, Shift Handover, and Pause Queue operations alongside consultation room, queue state, and average consultation duration indicators. Doctor filter tabs switch views cleanly, top KPI cards summarize Waiting, In Consultation, Done, and Estimated Wait figures, and the searchable Waiting roster lets desk staff manage arrivals and no-shows in real time.

### Figure 6.17: Receptionist QR Check-In and Reference Lookup Modal

Description:

Figure 6.17 captures the QR / Reference Check-In dialog opened from the receptionist queue board. The modal supports three real-world check-in workflows: live camera QR scanning ("Scan with Camera"), uploading a saved QR image ("Upload QR Image"), and direct lookup by alphanumeric reference code. After resolving the booking, the dialog previews the patient token, clinician, time, and status badge before confirming desk check-in.

### Figure 6.18: Doctor Consultation Queue Management Screen

Description:

Figure 6.18 shows the Clinic Queue Board from a signed-in doctor's perspective (`Dr. Rajeshwar Rao · Doctor`). The sidebar exposes practitioner-appropriate modules (`Queue Board`, `Analytics`, `Leaves`, `TV Board`), while the center console highlights the active patient currently in consultation (`NOW SERVING #1 · Anitha Rao`) with bottom primary action controls for `Call Next`, `Complete`, and `No-Show`, streamlining clinical room throughput.

### Figure 6.19: Clinic Performance Analytics and Peak-Hour Distribution Screen

Description:

Figure 6.19 depicts the Clinic Performance Analytics dashboard for clinic administrators. Time-window selectors (`7d`, `14d`, `30d`) and an `Export CSV` control sit beside four top KPI cards tracking Total Bookings, No-Show Rate, Average Actual Wait (alongside wait-time Mean Absolute Error metrics), and Patient Rating. Beneath the cards, visual panels display hourly Peak Hour Distribution bars, per-doctor utilization metrics (`Booked`, `Done`, and `Consult Min`), and Recent Patient Feedback.

### Figure 6.20: Clinic Administrator Doctor Roster Management Screen

Description:

Figure 6.20 displays the Clinic Administrator's Doctor Management interface (`Doctors`). Alongside an `+ Add Doctor` button, structured cards display each practitioner's name, specialty, work email, assigned consultation room (`Room 101`, `Room 102`, `Room 103`), default slot duration, and an `Edit` button for updating doctor configuration.

### Figure 6.21: Weekly Split-Shift Doctor Schedule Editor Screen

Description:

Figure 6.21 showcases the Weekly Schedule Editor screen. Administrators select a practitioner from the doctor dropdown, adjust default consultation slot length in minutes, and use `Save Draft` or `Save Weekly Schedule` buttons to manage publication safely. Each day of the week from Sunday through Saturday provides multi-shift start/end pickers (such as `09:00 to 13:00` and `14:00 to 23:50`), deletion actions, and `+ Add time range` controls.

### Figure 6.22: Leave Calendar, Substitute Reassignment, and Bulk Closure Screen

Description:

Figure 6.22 illustrates the Leaves & Custom Hours management interface. Administrators and clinicians can schedule single-day holidays or custom hours, use the Substitute Doctor Reassignment card to transfer active bookings to a covering doctor on a specified visit date, or use Bulk Clinic Holiday Closure to close multiple dates clinic-wide in a single operation.

### Figure 6.23: Clinic Profile Settings and Granular Staff Permissions Screen

Description:

Figure 6.23 presents the Clinic Profile & Staff configuration console. The top panel configures clinic identity details, late-arrival grace minutes, automatic no-show thresholds, and default queue fairness policy. The bottom Clinic Staff & Admins section manages onboarding and fine-grained capability toggles (`canOverrideQueue`, `canExportAnalytics`, `canManageServices`, `canReassignDoctors`, `canManageStaff`) individually for each receptionist and administrator.

### Figure 6.24: System Health, Outbox/DLQ, Audit Hash Chain, and Clinic Services Console

Description:

Figure 6.24 depicts the System Health & Clinic Services screen. Four telemetry cards display live PostgreSQL connectivity and latency, Redis status and messaging channel circuit breakers, Notification Outbox and Dead-Letter Queue (DLQ) counts alongside active staff sessions, and cryptographic Audit Hash Chain integrity verification. Below the Dead-Letter Notification Queue card, Consultation Services lists customizable visit services, durations, and buffer intervals alongside an `+ Add Service` creation bar.

### Figure 6.25: Cross-Clinic Platform Operations Control Portal

Description:

Figure 6.25 illustrates the top-level Platform Operations Control portal accessible to the System Administrator (`SYSTEM_ADMIN`). Six platform-wide KPI cards display totals across Clinics, Active Doctors, Clinic Staff, Patients, Upcoming Appointments, and Outbox DLQ count, followed by global overview panels for Registered Clinics and Platform Operators & Staff across tenants.

---

## Part 2: Complete Results Screenshots (Named by Figure Number)

- **Figure 6.1:** [Figure_6.1.png](./Figure_6.1.png)
- **Figure 6.2:** [Figure_6.2.png](./Figure_6.2.png)
- **Figure 6.3:** [Figure_6.3.png](./Figure_6.3.png)
- **Figure 6.4:** [Figure_6.4.png](./Figure_6.4.png)
- **Figure 6.5:** [Figure_6.5.png](./Figure_6.5.png)
- **Figure 6.6:** [Figure_6.6.png](./Figure_6.6.png)
- **Figure 6.7:** [Figure_6.7.png](./Figure_6.7.png)
- **Figure 6.8:** [Figure_6.8.png](./Figure_6.8.png)
- **Figure 6.9:** [Figure_6.9.png](./Figure_6.9.png)
- **Figure 6.10:** [Figure_6.10.png](./Figure_6.10.png)
- **Figure 6.11:** [Figure_6.11.png](./Figure_6.11.png)
- **Figure 6.12:** [Figure_6.12.png](./Figure_6.12.png)
- **Figure 6.13:** [Figure_6.13.png](./Figure_6.13.png)
- **Figure 6.14:** [Figure_6.14.png](./Figure_6.14.png)
- **Figure 6.15:** [Figure_6.15.png](./Figure_6.15.png)
- **Figure 6.16:** [Figure_6.16.png](./Figure_6.16.png)
- **Figure 6.17:** [Figure_6.17.png](./Figure_6.17.png)
- **Figure 6.18:** [Figure_6.18.png](./Figure_6.18.png)
- **Figure 6.19:** [Figure_6.19.png](./Figure_6.19.png)
- **Figure 6.20:** [Figure_6.20.png](./Figure_6.20.png)
- **Figure 6.21:** [Figure_6.21.png](./Figure_6.21.png)
- **Figure 6.22:** [Figure_6.22.png](./Figure_6.22.png)
- **Figure 6.23:** [Figure_6.23.png](./Figure_6.23.png)
- **Figure 6.24:** [Figure_6.24.png](./Figure_6.24.png)
- **Figure 6.25:** [Figure_6.25.png](./Figure_6.25.png)
