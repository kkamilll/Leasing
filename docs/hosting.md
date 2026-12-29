# Hosting

Aplikacja potrzebuje serwera i trwałego dysku na bazę SQLite. GitHub Pages, Vercel i Netlify się nie nadają: nie uruchomią serwera i nie zachowają pliku bazy. Na GitHub Pages działa tylko [demo](https://kkamilll.github.io/leasing/) z przykładowymi danymi w przeglądarce.

## Porównanie

| | Na komputerze (teraz) | Własny serwer (VPS) | Render, Railway, Fly.io | Później: kilka serwerów |
| --- | --- | --- | --- | --- |
| Baza | SQLite | SQLite | SQLite na płatnym trwałym dysku | PostgreSQL, np. Neon lub Supabase |
| Gdzie są dane | katalog `data/` | ścieżka w `DATA_DIR` | dysk podłączony do usługi | w usłudze bazodanowej |
| HTTPS | niepotrzebny | Caddy | jest | jest |
| Zmiany w kodzie | nie | nie | nie | tak: `lib/store.js` |

SQLite to jeden plik obsługiwany przez samą aplikację, więc nie trzeba instalować ani opłacać serwera bazy. Wystarcza, dopóki aplikacja działa w jednej kopii.

## Opcja A: własny serwer (VPS) z Dockerem (zalecana)

1. W DNS domeny ustaw rekord A na adres IP serwera.
2. Pobierz kod i przygotuj katalog na dane. Kontener działa jako użytkownik o numerze 1000:

```bash
git clone https://github.com/kkamilll/leasing.git
cd leasing
mkdir -p data
sudo chown -R 1000:1000 data
```

3. W `Caddyfile` wpisz swoją domenę, a w `docker-compose.yml` odkomentuj `ADMIN_LOGIN` i `ADMIN_PASSWORD` i podaj własne hasło.
4. Uruchom:

```bash
docker compose up -d --build
```

Certyfikat HTTPS pobierze się sam. Aktualizacja: `git pull`, potem to samo polecenie. Dane zostają w `data/`.

## Opcja B: Render, Railway lub Fly.io

1. Utwórz usługę z tego repozytorium na podstawie `Dockerfile`.
2. Podłącz trwały dysk pod `/data`. Bez niego baza zniknie po restarcie. Przy błędzie zapisu sprawdź uprawnienia dysku, bo aplikacja działa jako użytkownik `node`.
3. Ustaw `TRUST_PROXY=1`, `ADMIN_LOGIN` i `ADMIN_PASSWORD`.
4. Adres do sprawdzania stanu: `/api/health`.

## Po wdrożeniu

- Zaloguj się, usuń `ADMIN_LOGIN` i `ADMIN_PASSWORD` z ustawień i zmień hasło.
- Nie wystawiaj aplikacji do internetu bez HTTPS.
- Uruchamiaj tylko jedną kopię aplikacji na tej samej bazie.

## Przeniesienie danych

Na komputerze wyeksportuj dane do pliku JSON, a na serwerze wybierz **Ustawienia → Przywróć z pliku JSON**.

## Kopie zapasowe

Codzienne kopie z 30 dni są w `data/backup/`, czyli na tym samym dysku. Regularnie zapisuj ten katalog poza serwerem.
