# Agentic Stock Dashboard: ghid de pornire și costuri

## Ce face aplicația

Este dashboard-ul tău de acțiuni și forex, plus o mică echipă de analiști AI (Claude):

* **Analistul de știri**: în fiecare zi citește titlurile recente pentru fiecare acțiune și explică de ce a urcat sau a scăzut.
* **Analistul macro**: interpretează datele FRED (inflație, dobânda Fed, șomaj, curba randamentelor, spread-ul de credit) și spune ce înseamnă pentru fiecare pereche valutară.
* **Analistul principal**: combină scorul tehnic/fundamental, știrile și macro într-un raport zilnic și explică scorul fiecărei acțiuni.
* **Chat**: îi pui întrebări analistului principal; el îi consultă pe ceilalți doi când e nevoie.

Totul rulează automat de luni până vineri, după închiderea bursei din SUA (23:30 ora României). Rapoartele apar în secțiunea **AI report**, câte un card pentru fiecare analist, și în panoul de detalii al fiecărui simbol. Rapoartele sunt scrise în română (se poate schimba în `config/agents.json`).

## Pași de pornire (o singură dată)

Toate în repository-ul `agentic-stock-dashboard` pe GitHub.

1. **Pornește site-ul:** Settings → Pages → la „Source” alege **GitHub Actions**.
2. **Cheia FRED:** Settings → Secrets and variables → Actions → New repository secret → nume `FRED_API_KEY`, valoarea e aceeași cheie pe care ai pus-o la primul dashboard. (Secretele nu se copiază automat între repository-uri.)
3. **Cheia Anthropic:** `ANTHROPIC_API_KEY` ai salvat-o deja.
4. **Prima rulare:** Actions → **Update data** → Run workflow. După 3–5 minute dashboard-ul apare la `https://carabushu.github.io/agentic-stock-dashboard/`, cu raportul AI.
5. **Limită de cheltuieli (recomandat):** în Claude Console (platform.claude.com) → Settings → Limits, pune o limită lunară, de exemplu 30–50 USD. Așa nu pot apărea surprize.

### Chatul (încă 10 minute)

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

## Estimare de costuri lunare

Prețuri Claude verificate pe 2 decembrie 2026 (platform.claude.com/docs/en/about-claude/pricing), în USD per milion de tokeni:

| Model | Intrare | Ieșire | Citire din cache |
|---|---|---|---|
| Claude Opus 5.5 (folosit acum) | 4 | 20 | 0,20 |
| Claude Sonnet 5.5 | 2 | 10 | 0,10 |
| Claude Haiku 5.5 | 0,10 | 0,50 | 0,01 |

**Ipoteze:** 5 acțiuni + 5 perechi forex; 22 de zile de bursă pe lună; până la 8 știri pe acțiune; analiștii zilnici pe nivel de efort „medium”, chatul pe „low”. Un token e aproximativ 3 caractere.

| Ce | Calcul aproximativ | Opus 5.5 / lună | Sonnet 5.5 / lună |
|---|---|---|---|
| Rularea zilnică (3 analiști) | ~20.000 tokeni intrare + ~11.000 ieșire pe zi ≈ 0,30–0,50 USD/zi × 22 | **7–11 USD** | 3,5–5,5 USD |
| Chat, folosire ușoară (3 întrebări/zi) | ~0,06–0,10 USD pe întrebare × 90 | **5–9 USD** | 2,5–4,5 USD |
| Chat, folosire obișnuită (10 întrebări/zi) | × 300 întrebări | **18–30 USD** | 9–15 USD |
| GitHub Actions + GitHub Pages | repository public | 0 | 0 |
| Cloudflare Workers | plan gratuit (100.000 cereri/zi) | 0 | 0 |

**Total estimat:** cam **12–20 USD/lună** cu chat ocazional și **25–40 USD/lună** cu chat zilnic, pe Opus 5.5. Cu Sonnet 5.5 costul se înjumătățește.

Costul real al fiecărei rulări zilnice apare pe dashboard, lângă titlul „AI report” („run cost ≈ …”), iar totalul lunar îl vezi în Claude Console → Usage.

**Ca să reduci costul:** în `config/agents.json` schimbă `"model"` în `"claude-sonnet-5-5"` (rapoartele zilnice), iar în `chat-worker/wrangler.toml` schimbă `MODEL` la fel (chatul). Calitatea scade puțin, costul se înjumătățește.

---

Unealtă personală de cercetare, nu sfat financiar. Analiza AI poate greși.
