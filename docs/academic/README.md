# ClinicQ — Academic Software Engineering Documentation Package

**Official Project Title:** LG 03 – HealthTech: Clinic Queue and Appointment Platform  
**Application Name:** ClinicQ  
**Scope:** Outpatient Appointment Scheduling, Token Queue Orchestration, Real-Time Waiting Room Display, QR Check-In, WhatsApp/SMS Notifications & Platform Governance (Non-EMR)

---

## Index of Deliverables (All 37 Software Engineering Items)

| Deliverable Group                                   | File                                                                               | Covered Topics                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Part 1 — Definition, Feasibility & SRS**          | [01_SYSTEM_DEFINITION_AND_SRS.md](./01_SYSTEM_DEFINITION_AND_SRS.md)               | 1. Abstract, 2. Problem Statement, 3. Objectives, 4. Existing vs Proposed System, 5. Feasibility Analysis (Technical, Economic, Operational), 6. Agile SE Process Model, 7. Requirements Engineering & Stakeholders, 8. Hardware/Software Specs, 9. Functional Requirements (`FR-01`–`FR-83`), 10. Non-Functional Requirements, 11. Scope & Non-EMR Boundaries, 12. Limitations, 13. Assumptions & Constraints |
| **Part 2 — Architecture & All 8 Diagrams**          | [02_ARCHITECTURE_DESIGN_AND_DIAGRAMS.md](./02_ARCHITECTURE_DESIGN_AND_DIAGRAMS.md) | 14. System Architecture, 15. ER Diagram (Prisma 20 Tables), 16. Use Case Diagram, 17. Activity Diagrams, 18. Sequence Diagrams, 19. Class Diagram, 20. Component Diagram, 21. Deployment Diagram, 22. Context & Level-1 DFD Diagrams                                                                                                                                                                           |
| **Part 3 — Database, API & Security Design**        | [03_DATABASE_API_SECURITY_DESIGN.md](./03_DATABASE_API_SECURITY_DESIGN.md)         | 23. Relational Database Design (20 Tables, Partial Unique & Monotonic Token Constraints), 24. REST & Socket.io API Design, 25. Multi-Layer Security & DPDP Privacy Architecture                                                                                                                                                                                                                                |
| **Part 4 — Implementation, Audit, QA & Conclusion** | [04_IMPLEMENTATION_UI_AND_EVALUATION.md](./04_IMPLEMENTATION_UI_AND_EVALUATION.md) | 26. Algorithms & Core Implementation, 27. UI/UX Flows, 28–29. Codebase Audit & Engineering Fixes, 30–34. Unit/Integration/Concurrency/Failure/E2E/Load/Lighthouse/DR Verification, 35. Risks & Limitations, 36. Future Scope, 37. Conclusion                                                                                                                                                                   |

## Companion Engineering Reference Documents

- [Functional Requirements FR-18 to FR-83](../functional-requirements-fr18-fr82.md)
- [Requirements Traceability Matrix](../requirements-traceability-matrix.md)
- [Complete Project Reference & Audit Baseline](../COMPLETE_PROJECT_DOCUMENTATION.md)
- [Architecture Decision Records](../adr/)
- [Runbooks (Disaster Recovery, Incident, Key Rotation)](../runbooks/)
