# Recherche: Geräteübergreifende Synchronisierung von Handschrift in Kladde

## Kurzfazit (Empfehlung)

Die beste praxisnahe Lösung ist das **Mitspeichern der Vektordaten als kompakter Seitenanhang** (`<object data-id="kl-ink-data" data-attachment="kladde-ink.json" data="name:…" type="application/json">`) parallel zu den bestehenden PNG-Zeichnungen. Echte OneNote-Tinte (InkML) lässt sich über Microsoft Graph nicht inkrementell per `PATCH` schreiben, und sowohl `POST .../pages` über `beta` als auch direktes Schreiben im binären `.one`-Format (`MS-ONESTORE`/`MS-FSSHTTPB`) bergen unvertretbare Risiken bis hin zum Verlust ganzer Seiten oder Notizbücher. Auch OneDrive-`approot` (`Files.ReadWrite.AppFolder`) scheidet als Primärlösung aus, weil die delegierte Berechtigung laut Graph-Doku nur für persönliche Microsoft-Konten gilt, Kladde aber auch Hochschul-/Organisationskonten unterstützt. Mit einem einzelnen `<object>`-Anhang pro Seite bleiben Handschriftzeichnungen in OneNote als saubere PNGs sichtbar, werden von OneNote byte-genau und ohne neue OAuth-Scopes mit der Seite synchronisiert und sind auf jedem Kladde-Gerät sofort wieder als Vektoren bearbeitbar – einziger Kompromiss ist ein kleines Anhang-Symbol auf der OneNote-Seite.

---

## Varianten-Vergleich

| Variante | (a) Optik in OneNote | (b) Vektor-Editierbar auf 2. Kladde-Gerät | (c) Echte Tinte in OneNote | Aufwand | Risiko (Datenverlust!) | Nutzen | Nötige Berechtigungen / Scopes |
|---|---|---|---|---|---|---|---|
| **1a. Graph `PATCH` mit InkML** | – (nicht unterstützt) | – | Nein | – | – | Keine | `Notes.ReadWrite` |
| **1b. Graph `POST /beta` mit `presentation-onenote-inkml` (Seite neu anlegen & alte löschen)** | Sehr gut (falls gültig) | Eingeschränkt (nur falls `includeInkML=true` alles liefert) | Ja | Hoch | **Sehr hoch** (neue `pageId`, Verlust von Historie/Links/Order, 500er/„Content not yet available“ ohne Validierung) | Hoch, aber zu fragil | `Notes.ReadWrite` |
| **2a. Seitenanhang `<object data-attachment="kladde-ink.json">` (Empfehlung)** | Gut (PNGs) + kleines `📎`-Symbol | **Ja, zuverlässig** | Nein (PNG) | **Gering–Mittel** | **Sehr gering** (PNGs bleiben selbst bei Löschung des Anhangs erhalten) | **Sehr hoch** | **`Notes.ReadWrite` (keine Änderung)** |
| **2b. Vektoren im PNG (`iTXt`/`tEXt`/`zTXt`-Chunk)** | Sehr gut (kein `📎`-Symbol) | **Unsicher** (Clients/Graph können inline-PNGs neu enkodieren/Chunks strippen; Kladde nutzt bisher `src`, nicht `data-fullres-src`) | Nein (PNG) | Mittel | **Mittel–Hoch** (stiller Verlust der Vektordaten bei Client-Sync/Skalierung) | Hoch, falls stabil (derzeit nicht verifizierbar) | `Notes.ReadWrite` |
| **2c. SVG statt PNG (`<img>` oder `<svg>`)** | **Nicht möglich** (Inline-`<svg>` verworfen, `<img>` akzeptiert nur TIFF/PNG/GIF/JPEG/BMP) | Nein | Nein | – | Hoch (verworfen/abgelehnt) | Keine | `Notes.ReadWrite` |
| **2d. HTML-Attribute (`alt`, `data-id`, `data-*`)** | Schlecht (`alt`-Missbrauch stört Screenreader/Tooltips; `data-*` wird verworfen) | **Nein** / unzuverlässig (Alt-Text überschreibbar/Längenrisiko) | Nein | Gering | Hoch (stiller Verlust/UI-Konflikte) | Gering | `Notes.ReadWrite` |
| **3. OneDrive AppFolder (`/me/drive/special/approot`)** | Sehr gut (PNGs, kein `📎`) | Ja (nur bei persönlichem Konto bzw. mit Vollzugriff) | Nein (PNG) | Mittel–Hoch | Mittel (Entkopplung bei Seiten-Kopie/Verschiebung; `pageId`-Abhängigkeit) | Hoch für MSA, schlecht für Uni/Firma | `Files.ReadWrite.AppFolder` (nur MSA!) bzw. **`Files.ReadWrite`** (Vollzugriff für Work/School) |
| **4. Natives `.one` (`MS-ONESTORE` / `MS-ONE` / `MS-FSSHTTPB`)** | Perfekt | Ja | Ja | **Extrem hoch** (Monate–Jahre, keine OSS-Schreib-Lib) | **Extrem hoch** (Notizbuch-Korruption/Sync-Bruch) | Theoretisch maximal, praktisch unrentabel | `Files.ReadWrite` / `Sites.ReadWrite.All` + Cobalt/SOAP |

*(Zu Punkt 1 „OneNote-Handschrift in Kladde ändern/löschen“: Da Graph kein InkML-`PATCH` kennt und `DELETE`/`POST`-Neuanlage von Seiten riskant ist, bleibt bestehende native OneNote-Tinte auf absehbare Zeit nur lesbar (`baseInk`).)*

---

## Detailanalyse & Belege

### 1. Echte Tinte über Microsoft Graph (`InkML`)

- **Lesen (`GET …/pages/{id}/content?includeInkML=true`)**: Funktioniert in Kladde bereits auf `v1.0` ([`src/main/graph.js`](../../src/main/graph.js#L138-L149)). Laut Microsofts ursprünglichem Blogbeitrag (*OneNote Ink BETA Apis*, 07.07.2017) liefert `GET` allerdings nicht jede Win32-OneNote-Tinte (oft nur nach „Als Zeichnung behandeln“ bzw. deaktivierter Handschrifterkennung), und `includeInkML=true` ist in der regulären `v1.0`-Dokumentation nicht als stabiles Feature dokumentiert ([Get OneNote content](https://learn.microsoft.com/en-us/graph/onenote-get-content)).
- **Schreiben per `POST` (`beta`)**: Der genannte Blogbeitrag dokumentiert für `POST` einen Multipart-Part mit `Content-Type: application/inkml+xml` und `Content-Disposition: form-data; name=presentation-onenote-inkml` – ursprünglich auf `onenote.com/api/beta`, später unter `graph.microsoft.com/beta/me/onenote/...` nutzbar:
  - Unterstützt nur ein strenges InkML-Subset (`ctxCoordinatesWithPressure` mit X/Y in `himetric` = 1/1000 cm als Ganzzahlen und `F` in `dev`, oder `ctxCoordinatesOnly`; `rasterOp` nur `copyPen` oder `maskPen`, kein `noOperation`; eindeutige IDs für `brush` und `trace`).
  - Bei ungültigem InkML gibt es laut Blogbeitrag **keine Validierungsfehler**, sondern HTTP `500` – oder die Seite wird mit `201`/`200` angelegt und bleibt in OneNote Web dauerhaft mit *„Content not yet available“* hängen ([Stack Overflow #48448654](https://stackoverflow.com/questions/48448654/created-a-page-with-onenote-ink-beta-api-it-says-content-not-yet-available)).
  - In der aktuellen Microsoft-Graph-Referenz für `POST pages` fehlt `presentation-onenote-inkml` vollständig ([Create OneNote pages](https://learn.microsoft.com/en-us/graph/onenote-create-page)).
- **Schreiben/Ändern per `PATCH`**: **Nicht unterstützt.** Laut [Update OneNote page content](https://learn.microsoft.com/en-us/graph/onenote-update-page) akzeptiert `PATCH` ausschließlich ein JSON-Befehlsarray (`append`, `insert`, `prepend`, `replace` auf HTML-Elemente) plus Binärparts für `<img>`/`<object>`. Microsoft-Antworten auf Stack Overflow bestätigen explizit, dass `PATCH` mit InkML nicht unterstützt wird ([SO #46039766](https://stackoverflow.com/questions/46039766/how-to-patch-a-page-using-the-new-onenote-ink-beta-apis), [SO #50520419](https://stackoverflow.com/questions/50520419/if-want-to-modify-how-the-ink-handwriting-in-a-page-should-be-implemented)).
- **Warum „Seite löschen und per `POST` neu erstellen“ keine Option ist**: Kladde speichert beim Zeichnen inkrementell (Autosave alle 8 s). Jedes `DELETE` + `POST` würde die `pageId` ändern, interne OneNote-Links und Caches brechen, `createdDateTime`/Versionshistorie/Reihenfolge zerstören und bei einem Netzwerkfehler oder InkML-Fehler die gesamte Seite des Nutzers gefährden.
- **Belege**:
  - [OneNote Ink BETA Apis – Microsoft 365 Developer Blog](https://devblogs.microsoft.com/microsoft365dev/onenote-ink-beta-apis/)
  - [Update OneNote page content – Microsoft Learn](https://learn.microsoft.com/en-us/graph/onenote-update-page)
  - [Create OneNote pages – Microsoft Learn](https://learn.microsoft.com/en-us/graph/onenote-create-page)
  - [Stack Overflow #46039766](https://stackoverflow.com/questions/46039766/how-to-patch-a-page-using-the-new-onenote-ink-beta-apis), [SO #50520419](https://stackoverflow.com/questions/50520419/if-want-to-modify-how-the-ink-handwriting-in-a-page-should-be-implemented), [SO #48448654](https://stackoverflow.com/questions/48448654/created-a-page-with-onenote-ink-beta-api-it-says-content-not-yet-available)
  - [Microsoft/InkMLjs (GitHub)](https://github.com/microsoft/InkMLjs)

### 2. Vektordaten direkt auf der Seite mitspeichern

#### 2a) Dateianhang `<object data-attachment="kladde-ink.json" data="name:…" type="application/json">`
- **Doku-Befund**: Laut [Add images, videos, and files](https://learn.microsoft.com/en-us/graph/onenote-images-files) und [Input and output HTML](https://learn.microsoft.com/en-us/graph/onenote-input-output-html) werden `<object>`-Elemente mit `data="name:<part>"`, `data-attachment="<dateiname>"`, `type="<mime>"` und optionalem `data-id` unverändert als Binärressource gespeichert und über `GET /me/onenote/resources/{id}/$value` ausgeliefert.
- **`PATCH`-Fähigkeit**: In [Update OneNote page content](https://learn.microsoft.com/en-us/graph/onenote-update-page) steht ausdrücklich in der Support-Matrix, dass **`object` innerhalb eines `div`** sowohl `insert` als auch `replace` über `#data-id` (ohne neu geladene generierte `id`!) unterstützt – genau wie Kladde es bereits für `img` in `kl-inkbox-{groupId}` nutzt.
- **Kladde-Integration**: [`src/renderer/page-view.js`](../../src/renderer/page-view.js#L43-L54) fängt `<object>` bereits in `sanitize()` ab und blendet das Element selbst aus (`data-kl-hidden`). Ein einzelner kompakter Anhang `kladde-ink.json` pro Seite (mit `data-id="kl-ink-data"`) kann von Kladde komplett unsichtbar gehalten und erst beim Speichern mitgepatcht werden.
- **Größenlimit**: Microsoft Graph hat ein **4-MB-Request-Limit** (HTTP 413 laut [Add images, videos, and files](https://learn.microsoft.com/en-us/graph/onenote-images-files)). Mit kompaktem Vektorformat (quantisierte Punkt-Triplets, optional Gzip) liegen selbst dicht beschriebene Seiten typischerweise bei wenigen 10 KB statt mehrerer Hundert KB.
- **Nachteil**: In OneNote (Windows/Web/Mobile) ist ein generisches Datei-Symbol (`📎 kladde-ink.json`) sichtbar. Durch Platzierung in einem eigenen absolut positionierten `div` (z. B. ganz oben links oder unterhalb des Inhalts) stört es die Zeichnungen nicht; wird es versehentlich in OneNote gelöscht, bleiben die gezeichneten PNGs trotzdem sichtbar.

#### 2b) Im PNG selbst (`tEXt` / `iTXt` / `zTXt`-Chunk)
- **Doku-Befund**: [Input and output HTML](https://learn.microsoft.com/en-us/graph/onenote-input-output-html) dokumentiert für `<img>` zwei URLs:
  - `src`: für Web/Mobil **optimierte** Version (`data-src-type`).
  - `data-fullres-src`: „the version of the image resource that was **originally embedded** in the page“ (`data-fullres-src-type`).
- **Achtung in Kladde**: [`src/renderer/page-view.js`](../../src/renderer/page-view.js#L35-L42) liest aktuell nur `src`, nicht `data-fullres-src`.
- **Risiko**: Obwohl Graph bei reinem API-Roundtrip über `data-fullres-src` meist das hochgeladene Original liefert, garantiert Microsoft nicht, dass OneNote-Desktop-/Web-/Mobilclients beim Synchronisieren, Skalieren, Zuschneiden oder Kopieren den PNG-Stream nicht neu enkodieren und Ancillary Chunks (`tEXt`/`iTXt`/`zTXt`) verwerfen. Ohne Live-Test gegen echte OneNote-Clients (aktuell nicht möglich) ist diese Variante als alleiniger Speicherort zu riskant. Als rein optionale Zusatzkopie oder spätere Ergänzung wäre sie erst nach empirischem Client-Test sinnvoll.

#### 2c) SVG statt PNG
- **Doku-Befund**: [Add images, videos, and files](https://learn.microsoft.com/en-us/graph/onenote-images-files) erlaubt für `<img>` explizit nur **TIFF, PNG, GIF, JPEG und BMP**. Inline-`<svg>` gehört nicht zum unterstützten Input-HTML ([Create OneNote pages](https://learn.microsoft.com/en-us/graph/onenote-create-page)) und wird auch von Kladde in `DROP_TAGS` ([`src/renderer/page-view.js`](../../src/renderer/page-view.js#L11)) verworfen. `<object type="image/svg+xml">` zeigt in OneNote nur ein Datei-Icon, keine Zeichnung. **Nicht machbar.**

#### 2d) HTML-Attribute / `alt` / `data-*`
- **Doku-Befund**: Laut [Input and output HTML](https://learn.microsoft.com/en-us/graph/onenote-input-output-html) und [Absolute positioned elements](https://learn.microsoft.com/en-us/graph/onenote-abs-pos) überleben auf `<img>` nur feste Attribute (`alt`, `data-id`, `data-tag`, `width`, `height`, eingeschränktes `style`).
  - Beliebige `data-*`-Attribute (z. B. `data-strokes`) sind nicht Teil des Schemas und werden bei der HTML-Normalisierung entfernt (analog zu nicht-beitragenden `<div>`s).
  - `display:none` steht nicht in der Liste unterstützter CSS-Properties; HTML-Kommentare überleben die Server-Normalisierung nicht.
  - `alt` überlebt zwar, ist aber als JSON-Container ungeeignet: Screenreader lesen Rohdaten vor, OneNote zeigt sie im Alt-Text-Dialog (wo Nutzer/Clients sie überschreiben können), und lange Attributwerte riskieren Abschneiden bzw. Blähung des HTML-Dokuments.

### 3. Vektordaten im App-Ordner von OneDrive (`Files.ReadWrite.AppFolder`, `/me/drive/special/approot`)

- **Auf den ersten Blick attraktiv**: Kein `📎`-Symbol auf der OneNote-Seite, `approot` existiert grundsätzlich unter `/me/drive/special/approot` ([Get Special Folders](https://learn.microsoft.com/en-us/graph/api/drive-get-specialfolder), [App Folder – OneDrive API](https://learn.microsoft.com/en-us/onedrive/developer/rest-api/concepts/special-folders-appfolder)).
- **Entscheidender Hinderungsgrund für Kladde**:
  - Kladde richtet sich ausdrücklich sowohl an **persönliche Microsoft-Konten** als auch an **Hochschul- und Organisationskonten** ([`README.md`](../../README.md#L21), [`src/main/auth.js`](../../src/main/auth.js#L83)).
  - Laut [Microsoft Graph Permissions Reference](https://learn.microsoft.com/en-us/graph/permissions-reference) und den Berechtigungstabellen von [Get Special Folders](https://learn.microsoft.com/en-us/graph/api/drive-get-specialfolder) gilt:
    - **`Files.ReadWrite.AppFolder`** (delegiert, Status *preview*) ist **nur für persönliche Microsoft-Konten (MSA)** freigegeben (zudem gibt es Berichte über Provisioning-Fehler beim Erstzugriff, [SO #73739333](https://stackoverflow.com/questions/73739333/the-files-readwrite-appfolder-scope-requires-additional-permissions-for-folder)).
    - Für **Work or School accounts (Entra ID / OneDrive for Business)** ist `Files.ReadWrite.AppFolder` nicht verfügbar ([SO #48667036](https://stackoverflow.com/questions/48667036/create-app-folder-in-one-drive-for-business-privileges), [SO #36433716](https://stackoverflow.com/questions/36433716/how-do-i-create-files-in-an-appfolder-in-onedrive-for-business-using-the-microso)); Schreibzugriff auf `approot` erfordert dort **`Files.ReadWrite`** – also Vollzugriff auf *alle* OneDrive-Dateien des Nutzers (oft auch durch Uni-Admins eingeschränkt).
- **Weitere Nachteile**: Zusätzlicher OAuth-Scope (erfordert erneute Zustimmung aller Nutzer), Entkopplung von OneNote-Seiten (beim Kopieren/Verschieben einer Seite in OneNote ändert sich die `pageId`, geteilte Notizbücher sehen den App-Ordner eines anderen Nutzers nicht), und zwei getrennte API-Writes pro Speichervorgang mit Konfliktrisiko.

### 4. Natives OneNote-Format (`MS-ONESTORE` / `MS-ONE` / `MS-FSSHTTPB`)

- **Technischer Aufbau**: Desktop-`.one`-Dateien sind binäre Revision-Store-Datenbanken mit Transaktionslog, Object Spaces und Property Sets ([`MS-ONESTORE`](https://learn.microsoft.com/en-us/openspecs/office_file_formats/ms-onestore/ae670cd2-4b38-4b24-82d1-87cfb2cc3725), [`MS-ONE`](https://learn.microsoft.com/en-us/openspecs/office_file_formats/ms-one/73d22548-a613-4350-8c23-07d15576be50)); Cloud-Sync nutzt Cobalt/SOAP-Binärpakete über [`MS-FSSHTTPB`](https://learn.microsoft.com/en-us/openspecs/sharepoint_protocols/ms-fsshttpb/f59fc37d-2232-4b14-baac-25f98e9e7b5a). Normale Graph-Drive-Downloads/Uploads auf `.one`-Cloud-Notizbücher scheitern zudem häufig oder liefern keine direkt beschreibbaren Abschnittsdateien (vgl. [SO #66684312](https://stackoverflow.com/questions/66684312/unable-to-download-onenote-file-using-microsoft-graph-api-503-serviceunavailab)).
- **Bibliotheks-Lage**:
  - Open-Source-Projekte wie [`msiemens/onenote.rs` (`onenote_parser`)](https://github.com/msiemens/onenote.rs) ([docs.rs](https://docs.rs/onenote_parser/latest/onenote_parser/)) parsen `MS-FSSHTTPB`/`MS-ONESTORE`/`MS-ONE` inklusive Tinte, erklären aber explizit: **„Non-Goals: The ability to write OneNote files“**. Auch `libmson`, `pyOneNote`, Apache Tika und [`AlienTechSoftware/notecraft`](https://github.com/AlienTechSoftware/notecraft) (eigener Speicher statt `.one`-Schreiber) bieten kein `.one`-Schreiben.
  - Kommerzielle SDKs wie *Aspose.Note* (.NET/Java, proprietär, kostenpflichtig) passen lizenz-/stacktechnisch nicht zu Kladde (Electron/JS, nicht-kommerziell) und bieten kein vollständiges freies Ink-Roundtripping mit Cloud-Cobalt-Sync.
- **Aufwand & Risiko**: Eigenentwicklung eines Schreibers inkl. ISF-Tinte, Revision-Log und `MS-FSSHTTPB`-Sync bedeutet **Personenmonate bis -jahre** Aufwand bei **maximalem Datenverlustrisiko** (ein einziger Offset-/Transaktionsfehler korrumpiert echte Notizbücher).

---

## Konkreter Umsetzungsplan für Variante 2a (`<object data-attachment="kladde-ink.json">`)

Ziel: Keine Änderung an OAuth-Scopes (`Notes.ReadWrite` bleibt), kompatibel mit allen Kontotypen, Abwärtskompatibilität mit lokalem Speicher `~/.config/Kladde/speicher/stift/`.

1. **Neues Modul `src/renderer/ink-sync/` produktiv einbinden** (Prototyp liegt bereits vor):
   - `codec.js`: Kompakt-Format (`format: "kladde-ink", v: 1`) mit auf `0.1 px` / `0.001` Druck quantisierten `[x, y, p]`-Triplets (spart >50 % JSON-Größe gegenüber `{x, y, p, t}`-Objekten; optional Gzip über `CompressionStream` bei sehr großen Seiten).
   - `commands.js`: Erkennung von `<object data-id="kl-ink-data">` / `data-attachment="kladde-ink.json"`, Erzeugen der `PATCH`-Befehle (`append` in `body` für neues `div[data-id="kl-inkdata-box"]`, `replace` auf `#kl-ink-data` bei Update, `replace` mit `""` beim Löschen aller Striche), sowie Zusammenführen von Remote- und Lokalstand (`mergeInkSources`).

2. **`src/main/main.js` & `src/preload.js` (oder bestehendes `kladde-res://`-Protokoll)**:
   - Optionaler IPC-Handler `onenote:resource` (oder einfacher `fetch('kladde-res://r/...')` direkt im Renderer mit `graph.resource(id)` dahinter).
   - Wichtig: In [`src/main/main.js`](../../src/main/main.js#L225-L234) cached `kladde-res://` bereits nach `resourceId`. Da OneNote bei jedem `replace` eines `<object>` eine **neue** `resourceId` erzeugt, ist dieses Caching automatisch versionssicher und liefert auch offline zwischengespeicherte Vektoren aus `store`.

3. **`src/renderer/page-view.js`**:
   - In `sanitize()`: `<object>` mit `data-id="kl-ink-data"` oder `data-attachment="kladde-ink.json"` als internes Kladde-Steuerobjekt erkennen und **keinen** `📎`-Chip im Editor anzeigen (einfach mit `data-kl-hidden` verstecken).
   - Beim Zählen/Positionieren der Container: `div[data-id="kl-inkdata-box"]` wie `kl-inkbox-*` als Nicht-Text-Container überspringen (nicht als `contenteditable`-Outline behandeln).
   - In `show(meta, content, resolvedInk, opts)`: Mit `mergeInkSources` arbeiten, sodass Remote-Vektoren Vorrang haben (außer lokaler Stand hat ungespeicherte/neuere Offline-Änderungen) und Gruppen gelöscht werden, deren `<img data-id="kl-ink-<gid>">` in OneNote entfernt wurde.
   - In `buildSave()`: Wenn `this._inkDirty()`, neben den geänderten PNG-Binaries (`binaries.push(...)`) auch das kodierte `kladde-ink.json` als Multipart-Teil (`type: 'application/json'`) anhängen und die Befehle aus `buildInkAttachmentCommands(...)` zu `commands` hinzufügen. Außerdem `hasInkAttachment` / `hasInkDataBox` aus dem geladenen HTML merken.

4. **`src/renderer/app.js`**:
   - In `openPage()`: Nach `k.onenote.page(page.id)` mit `findInkAttachment(content.html)` prüfen, ob die Seite ein Vektor-`<object>` besitzt. Falls ja, `kladde-res://r/${encodeURIComponent(resourceId)}` laden, mit `decodeInkAuto()` dekodieren und anschließend über `k.ink.save(page.id, merged)` im lokalen Zwischenspeicher ablegen, bevor `view.show(...)` aufgerufen wird.
   - Bei Fehler beim Laden der Ressource (z. B. offline ohne Cache) sauber auf `localInk` zurückfallen und Nutzer dezent hinweisen, damit keine lokalen Vektoren überschrieben werden.

5. **Tests & Verifikation**:
   - Unit-Tests für `PageView.buildSave` / `sanitize` (mit gemocktem HTML inkl. `<object data-id="kl-ink-data">`) ergänzen.
   - Manueller Smoke-Test nach Behebung der MS-Anmeldung: Seite auf Gerät A zeichnen → auf Gerät B öffnen & Strich radieren/ergänzen → Darstellung in OneNote Web/Desktop prüfen (PNG-Qualität + Position des Anhang-Symbols).

---

## Prototyp (ohne Microsoft-Konto testbar)

Unter [`src/renderer/ink-sync/`](../../src/renderer/ink-sync/) und [`test/ink-sync/`](../../test/ink-sync/) liegt ein lauffähiger, abhängigkeitsfreier Prototyp für den Vektor-Codec, optionale Gzip-Komprimierung, HTML-Anhangserkennung, Graph-`PATCH`-Befehlserzeugung und Remote/Lokal-Abgleich:

- [`src/renderer/ink-sync/codec.js`](../../src/renderer/ink-sync/codec.js)
- [`src/renderer/ink-sync/commands.js`](../../src/renderer/ink-sync/commands.js)
- [`test/ink-sync/ink-sync.test.js`](../../test/ink-sync/ink-sync.test.js)

`npm test` (`node --test test/`) läuft mit **45 von 45 bestandenen Tests** (inkl. 7 neuer Tests für `ink-sync`).
