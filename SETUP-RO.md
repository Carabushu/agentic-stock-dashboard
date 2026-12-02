# Agentic Stock Dashboard: ghid de pornire și costuri

## Ce face aplicația

Este dashboard-ul tău de acțiuni și forex, plus o mică echipă de analiști AI (Claude):

* **Analistul de știri**: în fiecare zi citește titlurile recente pentru fiecare acțiune și explică de ce a urcat sau a scăzut.
* **Analistul macro**: interpretează datele FRED (inflație, dobânda Fed, șomaj, curba randamentelor, spread-ul de credit) și spune ce înseamnă pentru fiecare pereche valutară.
* **Analistul principal**: combină scorul tehnic/fundamental, știrile și macro într-un raport zilnic și explică scorul fiecărei acțiuni.
* **Chat**: îi pui întrebări analistului principal; el îi consultă pe ceilalți doi când e nevoie.

**Acum analiștii AI sunt opriți pe rularea zilnică**, ca să nu ai costuri automate. Datele bursiere (prețuri, scoruri, grafice) se actualizează în continuare gratuit în fiecare zi lucrătoare, la 23:30 ora României. Analiștii AI rulează doar când îi pornești tu (vezi mai jos). Rapoartele apar în secțiunea **AI report**, câte un card pentru fiecare analist, și în panoul de detalii al fiecărui simbol. Rapoartele sunt scrise în română (se poate schimba în `config/agents.json`).

## Pași de pornire (o singură dată)

Toate în repository-ul `agentic-stock-dashboard` pe GitHub.

1. **Pornește site-ul:** Settings → Pages → la „Source” alege **GitHub Actions**.
2. **Cheia FRED:** Settings → Secrets and variables → Actions → New repository secret → nume `FRED_API_KEY`, valoarea e aceeași cheie pe care ai pus-o la primul dashboard. (Secretele nu se copiază automat între repository-uri.)
3. **Cheia Anthropic:** `ANTHROPIC_API_KEY` ai salvat-o deja.
4. **Ramura principală:** Settings → General → „Default branch” → apasă ⇄ → alege **main** → confirmă.
5. **Prima rulare:** Actions → **Update data** → Run workflow. După 3–5 minute dashboard-ul apare la `https://carabushu.github.io/agentic-stock-dashboard/`.
6. **Limită de cheltuieli (recomandat):** în Claude Console (platform.claude.com) → Settings → Limits, pune o limită lunară, de exemplu 30–50 USD. Așa nu pot apărea surprize.

## Cum pornești analiștii AI

* **O singură dată, când vrei tu:** Actions → **Update data** → Run workflow → bifează **„Run the AI analysts now”** → Run workflow. În 3–5 minute raportul apare pe dashboard. Costă aproximativ 0,15–0,25 USD de rulare.
* **Automat în fiecare zi lucrătoare:** pe GitHub deschide fișierul `config/agents.json`, apasă creionul (Edit), schimbă `"daily_ai": false` în `"daily_ai": true` și apasă „Commit changes”. Ca să oprești din nou, pui înapoi `false`.

### Chatul (opțional, încă 10 minute)

Chatul nu costă nimic până nu îl configurezi și nu pui întrebări.

Pagina dashboard-ului e publică, deci nu poate ține cheia API secretă. De aceea chatul trece printr-un mic server gratuit la Cloudflare, care ține cheia ascunsă și cere o parolă aleasă de tine.

1. Fă-ți cont gratuit pe **cloudflare.com**.
2. În Cloudflare deschide o dată **Workers & Pages** (îți cere să alegi un subdomeniu `.workers.dev`; alege orice). Pe aceeași pagină, în dreapta, vezi **Account ID**: copiază-l.
3. Sus-dreapta → My Profile → **API Tokens** → Create Token → șablonul **„Edit Cloudflare Workers”** → Continue → Create. Copiază token-ul.
4. Pe GitHub, adaugă trei secrete noi (Settings → Secrets and variables → Actions):
   * `CLOUDFLARE_API_TOKEN`: token-ul de la pasul 3
   * `CLOUDFLARE_ACCOUNT_ID`: Account ID de la pasul 2
   * `CHAT_PASSWORD`: o parolă inventată de tine pentru chat
5. Actions → **Deploy chat server** → Run workflow. Adresa serverului se salvează singură în dashboard.
6. Pe dashboard: ⚙ (Settings) → **Chat password** → scrie parola de la pasul 4 → Save. Apasă butonul 💬 din dreapta-jos.

## Estimare de costuri

Modelul folosit acum: **Claude Sonnet 5.5**, mai ieftin decât Opus 5.5. Prețuri verificate pe 2 decembrie 2026 (platform.claude.com/docs/en/about-claude/pricing), în USD per milion de tokeni:

| Model | Intrare | Ieșire | Citire din cache |
|---|---|---|---|
| Claude Sonnet 5.5 (folosit acum) | 2 | 10 | 0,10 |
| Claude Opus 5.5 | 4 | 20 | 0,20 |

**Ipoteze:** 5 acțiuni + 5 perechi forex; până la 8 știri pe acțiune; un token e aproximativ 3 caractere; 22 de zile de bursă pe lună.

| Ce | Cost cu Sonnet 5.5 |
|---|---|
| Datele bursiere zilnice, site-ul, GitHub, Cloudflare | **0 USD** |
| O rulare a celor 3 analiști, pornită de tine | ~0,15–0,25 USD |
| Analiștii zilnic, dacă pornești `daily_ai` | ~3,5–5,5 USD/lună |
| O întrebare în chat | ~0,03–0,05 USD |
| Chat, 3 întrebări pe zi | ~2,5–4,5 USD/lună |

**Cum e acum (analiștii opriți, fără chat): 0 USD/lună.** Plătești doar ce pornești tu: de exemplu, 4 rulări manuale pe lună costă în jur de 1 USD.

Costul real al fiecărei rulări apare pe dashboard, lângă titlul „AI report” („run cost ≈ …”), iar totalul îl vezi în Claude Console → Usage.

Dacă vrei rapoarte mai bune, poți trece înapoi pe Opus 5.5 (costul se dublează): în `config/agents.json` pui `"model": "claude-opus-5-5"`, iar în `chat-worker/wrangler.toml` pui `MODEL = "claude-opus-5-5"`.

---

Unealtă personală de cercetare, nu sfat financiar. Analiza AI poate greși.
