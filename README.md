# Leasing i Wypożyczalnia

Aplikacja do obsługi wypożyczalni sprzętu i leasingu: wypożyczenia, rezerwacje, zwroty z rozliczeniem kaucji, umowy leasingowe z harmonogramem rat, klienci, sprzęt, raporty, użytkownicy i dziennik zmian.

Nie wymaga instalowania żadnych bibliotek — tylko **Node.js 22.13 lub nowszy** (baza SQLite jest wbudowana w Node).

## Uruchomienie lokalne (Windows)

1. Kliknij dwa razy **`START.bat`** — otworzy się przeglądarka z adresem `http://localhost:3000`.
2. Przy pierwszym uruchomieniu utwórz konto administratora.
3. (Opcjonalnie) na pulpicie kliknij „Wczytaj dane przykładowe”, żeby zobaczyć, jak to działa.

Albo z terminala: `npm start`. Testy automatyczne: `npm test`.

Lokalnie serwer słucha tylko na `127.0.0.1` — nikt z sieci nie ma do niego dostępu.

## Funkcje

| Moduł | Co robi |
|---|---|
| **Pulpit** | Zwroty po terminie i na 7 dni, rezerwacje do wydania, zaległe raty, przeglądy techniczne, przychód z miesiąca |
| **Wypożyczenia** | Kilka sprzętów w jednym wypożyczeniu, indywidualne stawki, rabat, kaucja, przedłużanie, protokół wydania do druku |
| **Rezerwacje** | Rezerwacja na przyszłe daty z kontrolą kolizji terminów, wydanie z rezerwacji, anulowanie |
| **Zwroty** | Naliczenie dni, dopłaty za spóźnienie, opłaty za uszkodzenia; rozliczenie z kaucją; uszkodzony sprzęt trafia do serwisu; protokół zwrotu |
| **Kalendarz** | Oś czasu dostępności każdego sprzętu (wydane / po terminie / rezerwacje / leasing) |
| **Leasing** | Kalkulator raty (annuitet, wpłata własna, wykup), harmonogram, księgowanie wpłat, zakończenie (wykup / zwrot / rozwiązanie), wydruk harmonogramu |
| **Sprzęt** | Kategorie, statusy, terminy przeglądów, historia wypożyczeń i przychód z każdej pozycji |
| **Klienci** | Osoby i firmy, dokument tożsamości, blokowanie dłużników, historia, przypomnienia e-mail/telefon jednym kliknięciem |
| **Raporty** | Przychody miesięcznie, wykorzystanie sprzętu (%), najlepsi klienci, eksport CSV |
| **Administracja** | Użytkownicy z rolami, dziennik zmian (kto, co, kiedy, IP), dane firmy na wydrukach, kopie zapasowe, eksport/import |

## Bezpieczeństwo

- Logowanie; hasła hashowane **scrypt** z solą (nie da się ich odczytać z bazy).
- Role: **Pracownik** (codzienna obsługa) i **Administrator** (usuwanie, użytkownicy, ustawienia, kopie, dziennik).
- Sesje w ciasteczku `HttpOnly; SameSite=Strict` (+ `Secure` na HTTPS), wygasają po 12 h bezczynności; zmiana hasła wylogowuje inne urządzenia.
- Blokada po 5 nieudanych logowaniach (15 min), nieudane próby trafiają do dziennika.
- Ochrona CSRF (własny nagłówek + kontrola `Origin`), nagłówki CSP, `X-Frame-Options`, HSTS na HTTPS.
- Walidacja wszystkich danych po stronie serwera, ochrona przed XSS (escapowanie) i wstrzykiwaniem formuł w eksporcie CSV.
- Każda operacja zapisuje się w całości albo wcale (transakcje SQLite).
- Pierwsze konto administratora można utworzyć tylko z komputera, na którym działa serwer.

## Dane i kopie zapasowe

- Baza: `data/leasing.sqlite`.
- Automatyczna kopia codziennie do `data/backup/` (ostatnie 30 dni) + ręczna z poziomu Ustawień.
- **Ważne:** kopie na tym samym dysku nie chronią przed awarią dysku. Regularnie kopiuj folder `data/backup` na pendrive / do chmury.
- Przywracanie: Ustawienia → „Przywróć z pliku JSON” albo zatrzymaj serwer i podmień `data/leasing.sqlite` plikiem z `data/backup/`.

## Hosting (gdy będziesz gotów)

Zalecane: mały serwer VPS (np. 1 vCPU / 1 GB RAM wystarczy) z Dockerem i własną domeną.

```bash
# na serwerze, w folderze z aplikacją
nano Caddyfile                     # wpisz swoją domenę
docker compose up -d               # aplikacja + automatyczny certyfikat HTTPS
```

Pierwsze konto administratora na serwerze: odkomentuj `ADMIN_LOGIN` i `ADMIN_PASSWORD` w `docker-compose.yml`, uruchom, zaloguj się, potem usuń te linie i zmień hasło.

Bez Dockera: `HOST=127.0.0.1 TRUST_PROXY=1 node server.js` za Nginx/Caddy z HTTPS (np. jako usługa systemd).

**Nigdy nie wystawiaj aplikacji do internetu bez HTTPS.**

### Zmienne środowiskowe

| Zmienna | Domyślnie | Opis |
|---|---|---|
| `PORT` | `3000` | Port HTTP |
| `HOST` | `127.0.0.1` | Adres nasłuchu (`0.0.0.0` w Dockerze) |
| `DATA_DIR` | `./data` | Folder z bazą i kopiami |
| `TRUST_PROXY` | — | `1` gdy aplikacja stoi za reverse proxy (poprawne IP i wykrywanie HTTPS) |
| `COOKIE_SECURE` | auto | `1` wymusza ciasteczko `Secure` |
| `ADMIN_LOGIN`, `ADMIN_PASSWORD` | — | Tworzą pierwsze konto administratora, gdy baza nie ma użytkowników |
| `ALLOW_REMOTE_SETUP` | — | `1` pozwala utworzyć pierwsze konto przez przeglądarkę z innego komputera |

## Struktura

```
server.js          serwer HTTP, trasy API, uprawnienia, nagłówki bezpieczeństwa
lib/logic.js       logika biznesowa (wypożyczenia, rezerwacje, zwroty, leasing, raporty)
lib/store.js       baza SQLite, transakcje, kopie zapasowe, dziennik
lib/auth.js        hasła, sesje, limit prób logowania
public/            interfejs (HTML/CSS/JS bez frameworków)
tests/             testy automatyczne API (npm test)
```

## Czego jeszcze nie ma (możliwe rozszerzenia)

- Faktury VAT / integracja z KSeF lub programem księgowym.
- Automatyczna wysyłka e-mail/SMS z przypomnieniami (teraz: gotowa wiadomość jednym kliknięciem).
- Częściowy zwrot (część sprzętu z wypożyczenia wraca wcześniej).
- Zdjęcia sprzętu i skany dokumentów.
- Podpis elektroniczny protokołów.
