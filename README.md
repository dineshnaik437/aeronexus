# AeroNexus — Intelligent Airport Disruption Management & Multi-Agent Recovery

**AeroNexus** is an academic decision-support platform that coordinates airport disruption recovery across **Hyderabad (HYD)**, **Mumbai (BOM)**, and **Visakhapatnam (VTZ)** using a sequential six-agent orchestration graph, a relational SQLite Airport Digital Twin, Groq LLM synthesis with deterministic fallback, live/simulated OpenSky aircraft telemetry, WhatsApp sandbox passenger notifications, and QR-based check-in.

> **Governance Disclaimer:** AeroNexus is an academic decision-support simulation and is **not** a certified air traffic control or airline dispatch system. Every AI-generated recovery recommendation requires explicit human administrator approval before execution.

---

## System Architecture

```mermaid
flowchart TD
    UI[Airport Operations Command Centre - React + Leaflet + Recharts] --> API[Express REST API + RBAC + Rate Limiting]
    API --> DE[Disruption Detection Engine & What-If Simulator]
    DE --> GRAPH[Sequential Six-Agent StateGraph]
    GRAPH --> A1[1. Flight Delay Agent]
    A1 --> A2[2. Passenger Agent]
    A2 --> A3[3. Gate Agent]
    A3 --> A4[4. Baggage Agent]
    A4 --> A5[5. Crew Agent]
    A5 --> A6[6. Resolution Agent]
    A6 --> LLM[Groq LLM Primary / Fallback + Zod Validation + Deterministic Fallback]
    LLM --> GOV[Human-in-the-Loop Approval Gate + Audit Trail]
    GOV --> DB[(SQLite Airport Digital Twin - 17 Tables)]
    API --> EXT[OpenSky Telemetry · Weather API · Twilio WhatsApp · QR Check-In]
```

## Six-Agent Sequential Workflow

```mermaid
sequenceDiagram
    participant Ops as Operations Officer
    participant Graph as StateGraph Orchestrator
    participant A1 as Flight Delay Agent
    participant A2 as Passenger Agent
    participant A3 as Gate Agent
    participant A4 as Baggage Agent
    participant A5 as Crew Agent
    participant A6 as Resolution Agent
    participant Admin as Ops Administrator

    Ops->>Graph: Trigger Disruption Simulation (e.g. HYD AI101 +90m)
    Graph->>A1: Analyze schedule, severity & weather
    A1->>A2: Shared AgentState (flight_delay_output)
    A2->>A3: Shared AgentState (passenger_output)
    A3->>A4: Shared AgentState (gate_output + conflicts)
    A4->>A5: Shared AgentState (baggage_output)
    A5->>A6: Shared AgentState (crew_output + duty risks)
    A6->>Graph: Validated Recovery Plan (PENDING_APPROVAL)
    Graph-->>Admin: Present prioritized actions & risks
    Admin->>Graph: Approve / Reject with audit comments
```

## Airport Digital Twin Schema (Core Relationships)

```mermaid
erDiagram
    AIRPORTS ||--o{ FLIGHTS : hosts
    AIRPORTS ||--o{ GATES : contains
    AIRPORTS ||--o{ CREW : bases
    AIRCRAFT ||--o{ FLIGHTS : operates
    FLIGHTS ||--o{ PASSENGERS : carries
    FLIGHTS ||--o{ BAGGAGE : loads
    FLIGHTS ||--o{ GATE_ASSIGNMENTS : occupies
    FLIGHTS ||--o{ CREW_ASSIGNMENTS : staffed_by
    FLIGHTS ||--o{ DISRUPTIONS : experiences
    DISRUPTIONS ||--o{ AGENT_EXECUTIONS : traces
    DISRUPTIONS ||--o{ RECOVERY_PLANS : generates
    RECOVERY_PLANS ||--o{ RECOVERY_ACTIONS : details
    PASSENGERS ||--o{ NOTIFICATIONS : receives
```

---

## Quick Start & Commands

1. **Install dependencies:**
   ```bash
   npm install
   ```
2. **Configure environment (optional keys):**
   Copy `.env.example` to `.env`. The application runs fully in academic demonstration mode even when `GROQ_API_KEY`, `OPENSKY_CLIENT_ID`, `WEATHER_API_KEY`, or `TWILIO_ACCOUNT_SID` are omitted.
3. **Run development server:**
   ```bash
   npm run dev
   ```
4. **Run automated test suite:**
   ```bash
   npm test
   ```
5. **Production build & start:**
   ```bash
   npm run build
   NODE_ENV=production npm start
   ```

## Security & AI Governance Highlights

- Passwords hashed server-side using `scrypt` with random per-user salts and timing-safe verification.
- First-run admin setup/claim flow when `ADMIN_PASSWORD` is unset; locks automatically once claimed.
- Server-verified `Authorization: Bearer` session tokens held strictly in client memory.
- Role-based access control (`admin` vs `operations`): only administrators can approve or reject recovery plans.
- Strict `zod` schema validation on all inputs and AI recovery outputs, forcing `requires_human_approval: true`.
- HMAC-SHA1 verification on `/webhooks/twilio` and automatic secret redaction in integration logs.
- Clearly labelled `SIMULATED_FALLBACK` provenance whenever external APIs are unconfigured or unreachable.
