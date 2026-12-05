# GDG positioning and presentation content

**Track:** AI & Intelligent Automation | **Domain:** HealthTech | **Tech:** Generative AI (Gemini), explainable analytics, automation, full-stack web.

**One-line pitch:** MediCareX AI turns hospital resource data into actionable operational insights through natural-language questions, stock-shortage risk analysis, intelligent alert prioritisation and automated reports - without ever touching patient data or making clinical decisions.

## Slide: Problem
Hospital admins juggle beds, doctors, medicines, ambulances and alerts across screens; shortages and stale data are noticed late.

## Slide: Solution (what is built)
- AI Copilot: ask in plain language, answers come from real hospital data via secure predefined tools.
- Medicine Stock Risk: transparent days-remaining estimate, honest "rule-based" label when history is too thin.
- Alert Intelligence: groups, de-duplicates, prioritises, explains, suggests - staff confirms.
- Daily Report: preview + PDF with every number computed by the backend.

## Slide: Responsible AI (the differentiator)
No patient data to the model - PII-free by construction. LLM cannot write queries or change anything. Every number validated against backend data, else a deterministic answer. Demo data is always labelled. Staff-only, hospital-scoped, rate-limited, audited.

## Slide: Architecture
Browser UI -> sanitiser -> tool functions -> Gemini (explain only) -> validator -> UI with sources and freshness. Provider abstraction: Gemini today, swappable.

## Slide: Demo script (2 minutes)
1 Dispense stock -> 2 Refresh insights (risk rises) -> 3 Read explanation -> 4 Ask "Which medicines are at risk of running out?" -> 5 Generate report/PDF.

## Slide: Honest limits and next steps
Simulated data; mirrored snapshot (server not yet system of record); shared staff code; forecast not clinically/operationally evaluated. Next: real hospital integration, individual accounts, forecast backtesting, live push (SSE).

## Claims to avoid
Not a diagnosis system. No real-time hospital integration. No forecasting-accuracy claim.
