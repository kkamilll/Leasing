# Leasing i Wypożyczalnia

[![Testy](https://github.com/kkamilll/leasing/actions/workflows/ci.yml/badge.svg)](https://github.com/kkamilll/leasing/actions/workflows/ci.yml)

Aplikacja dla wypożyczalni sprzętu i leasingu: wypożyczenia, rezerwacje, zwroty z kaucją, umowy z harmonogramem rat i raporty.

**[Demo na żywo](https://kkamilll.github.io/leasing/)** - działa w przeglądarce, na fikcyjnych danych, bez logowania.

![Pulpit](docs/screenshot.png)

## Funkcje

- **Wypożyczenia i rezerwacje:** kilka sprzętów naraz, stawki, rabat, kaucja, kontrola kolizji terminów, przedłużanie
- **Zwroty:** dopłaty za spóźnienie i uszkodzenia, rozliczenie kaucji, protokół do druku
- **Leasing:** kalkulator raty, harmonogram, wpłaty, wykup lub zakończenie umowy
- **Kalendarz:** oś czasu dostępności każdego sprzętu
- **Sprzęt i klienci:** przeglądy, historia, przychód, blokowanie dłużników, przypomnienia
- **Raporty:** przychody, wykorzystanie sprzętu, najlepsi klienci, eksport CSV
- **Administracja:** role, dziennik zmian, kopie zapasowe, eksport i import

## Uruchomienie

Wymaga Node.js 22.13 lub nowszego. Niczego więcej nie trzeba instalować.

```bash
npm start    # http://localhost:3000
```

W Windows wystarczy dwuklik na `START.bat`. Przy pierwszym wejściu utwórz konto administratora; na pulpicie możesz wczytać dane przykładowe.

| Komenda | Opis |
| --- | --- |
| `npm run dev` | Uruchomienie z restartem po zmianach |
| `npm test` | Testy API, logiki, bezpieczeństwa i demo |
| `npm run build:demo` | Buduje demo do katalogu `dist/` |

## Konfiguracja

| Zmienna | Domyślnie | Opis |
| --- | --- | --- |
| `PORT` | `3000` | Port HTTP |
| `HOST` | `127.0.0.1` | Adres nasłuchu (`0.0.0.0` w Dockerze) |
| `DATA_DIR` | `./data` | Baza i kopie |
| `TRUST_PROXY` | brak | `1` za reverse proxy |
| `COOKIE_SECURE` | auto | `1` wymusza ciasteczko `Secure` |
| `TZ` | systemowa | Strefa czasowa terminów (`Europe/Warsaw` w Dockerze) |
| `ADMIN_LOGIN`, `ADMIN_PASSWORD` | brak | Pierwsze konto administratora, gdy baza jest pusta |
| `ALLOW_REMOTE_SETUP` | brak | `1` pozwala założyć pierwsze konto z innego komputera |

Baza to `data/leasing.sqlite`, a codzienne kopie z 30 dni są w `data/backup/`. Kopiuj ten folder także poza komputer. Przywracanie: Ustawienia → Przywróć z pliku JSON albo podmiana pliku bazy przy zatrzymanym serwerze.

## Hosting

| | Gdzie | Baza | Co trzeba zrobić |
| --- | --- | --- | --- |
| **Teraz** | GitHub Pages (demo) | w przeglądarce, fikcyjne dane | nic, publikuje się po każdym `git push` |
| **Teraz** | Na komputerze | SQLite | `npm start` |
| **Może być** | Własny serwer (VPS) | SQLite | Docker, domena i HTTPS (Caddy) |
| **Może być** | Render, Railway, Fly.io | SQLite | podłączyć repozytorium i płatny trwały dysk |
| **Później** | Kilka serwerów | PostgreSQL, np. Neon lub Supabase | zmiany w kodzie zapytań do bazy |

Uruchomienie na serwerze (certyfikat HTTPS pobiera się sam):

```bash
nano Caddyfile          # wpisz swoją domenę
docker compose up -d --build
```

Nie wystawiaj aplikacji do internetu bez HTTPS. Krok po kroku (pierwsze konto, Render, kopie): [docs/hosting.md](docs/hosting.md). Plany: [TODO.md](TODO.md).

## Bezpieczeństwo

Hasła haszowane scryptem, role Pracownik i Administrator, blokada po 5 błędnych logowaniach, sesje wygasające po 12 h bezczynności, ochrona CSRF i XSS, nagłówki CSP, zapis w transakcjach. Importowane pliki są sprawdzane pole po polu, a eksport CSV jest zabezpieczony przed formułami. Lokalnie serwer jest dostępny tylko z tego komputera.

## Budowa

Node.js bez zewnętrznych bibliotek, wbudowane SQLite, interfejs w czystym JavaScript.

```
server.js   serwer, trasy API, uprawnienia
lib/        logika biznesowa, baza, logowanie
public/     interfejs
demo/       wersja działająca w przeglądarce (GitHub Pages)
scripts/    budowa demo
tests/      testy API, logiki, bezpieczeństwa i demo
```

## Autor

[Kamil](https://github.com/kkamilll). Wszelkie prawa zastrzeżone.
