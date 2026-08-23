# Party Game Launcher — ABC 5 Dasar MVP

**Status:** Ready for implementation planning  
**Game:** ABC 5 Dasar  
**Product direction:** Party Game Launcher  
**Primary platform:** Responsive web browser, mobile-first  
**Primary language:** Bahasa Indonesia  
**MVP target:** 2–8 players in a private room

---

## Problem Statement

Keluarga atau teman yang sedang berkumpul membutuhkan party game sederhana yang dapat dimainkan bersama tanpa instalasi aplikasi, pembuatan akun, atau setup yang rumit.

Game pertama adalah **ABC 5 Dasar**, permainan kategori berbasis huruf dengan twist social matching.

Semua pemain menerima huruf yang sama, lalu mengisi jawaban untuk kategori yang telah ditentukan Game Master. Berbeda dari permainan kategori yang memberi penghargaan pada jawaban unik, ABC 5 Dasar memberi poin lebih tinggi ketika jawaban seorang pemain **sama dengan setidaknya satu pemain lain**.

Core social moment yang ingin diciptakan adalah:

> “Ternyata kita kepikiran jawaban yang sama.”

MVP harus membuktikan bahwa mekanik tersebut menyenangkan ketika dimainkan oleh 2–8 orang melalui browser HP masing-masing.

Produk jangka panjang dapat menjadi launcher untuk beberapa party game, tetapi MVP hanya mencakup **ABC 5 Dasar**. Arsitektur tidak boleh berkembang menjadi generic game engine sebelum kebutuhan game kedua diketahui.

---

## Solution

Bangun aplikasi web mobile-first yang menyediakan:

1. launcher sederhana;
2. satu game aktif: **ABC 5 Dasar**;
3. pembuatan private room oleh Game Master;
4. join menggunakan room code dan display name;
5. anonymous identity tanpa signup/login UI;
6. shared realtime game state;
7. host-controlled letter selection;
8. host-controlled reshuffle sebelum huruf diterima;
9. secret answering;
10. server-authoritative scoring;
11. synchronized reveal;
12. round leaderboard;
13. final leaderboard;
14. reconnect/recovery berdasarkan authoritative room state.

Core game loop:

```text
Launcher
   ↓
Create / Join Room
   ↓
Lobby
   ↓
Letter Selection
   ↓
Host Accept Letter
   ↓
Answering
   ↓
Host Reveal
   ↓
Sequential Category Reveal
   ↓
Round Result
   ↓
Next Round
   ↓
...
Final Result
```

Scoring per kategori:

```text
Jawaban kosong / tidak submit       = 0
Jawaban unik                        = 50
Jawaban sama dengan pemain lain     = 100
```

---

## User Stories

### A. Launcher dan Game Entry

1. Sebagai pengguna, saya ingin membuka Party Game Launcher dari browser tanpa install aplikasi agar dapat langsung bermain.
2. Sebagai pengguna, saya ingin melihat **ABC 5 Dasar** sebagai game yang dapat dimainkan.
3. Sebagai pengguna, saya ingin dapat memilih antara membuat game baru atau bergabung dengan room yang sudah ada.
4. Sebagai pengguna mobile, saya ingin seluruh flow dapat digunakan pada browser HP tanpa horizontal scrolling atau interaction yang membutuhkan hover.

### B. Create Room

5. Sebagai Game Master, saya ingin memasukkan display name saya ketika membuat game.
6. Sebagai Game Master, saya ingin menentukan jumlah ronde.
7. Jumlah ronde harus berada pada rentang:
   - minimum: 1
   - default: 3
   - maximum: 10
8. Sebagai Game Master, saya ingin menentukan kategori yang digunakan untuk seluruh game.
9. Jumlah kategori harus berada pada rentang:
   - minimum: 2
   - default: 3
   - maximum: 8
10. Nama kategori tidak boleh kosong.
11. Nama kategori memiliki batas panjang maksimum 30 karakter.
12. Duplicate category setelah normalisasi harus ditolak. `Buah`, `buah`, dan ` BUAH ` dianggap sama.
13. Setelah konfigurasi valid, Game Master dapat membuat room.
14. Creator otomatis menjadi player sekaligus host.
15. Sistem menghasilkan room code unik yang dapat dibagikan kepada pemain lain.

### C. Join Room

16. Sebagai player, saya ingin memasukkan room code untuk menemukan game.
17. Room code diperlakukan case-insensitive.
18. Sebagai player, saya ingin memasukkan display name tanpa membuat account tradisional.
19. Display name harus 1–20 karakter dan di-trim.
20. Duplicate player name dalam room yang sama setelah normalisasi harus ditolak.
21. Room dapat menampung maksimal **8 pemain**.
22. Player ke-9 harus ditolak dengan pesan user-facing yang jelas.
23. Game dapat dimulai setelah minimal **2 pemain** berada di lobby.
24. Player tidak boleh join setelah game meninggalkan state `lobby`.
25. Tidak ada waiting list untuk room penuh.
26. Tidak ada password room dalam MVP.

### D. Lobby

27. Semua anggota room dapat melihat daftar player di lobby.
28. Host harus dapat dibedakan secara visual dari player lain.
29. Semua player dapat melihat jumlah pemain yang sudah bergabung.
30. Semua player dapat melihat jumlah ronde dan kategori game.
31. Hanya host yang dapat memulai game.
32. Tombol Start tidak dapat menjalankan game apabila total player kurang dari 2.

### E. Letter Selection

33. Ketika host memulai game, room berpindah ke state `letter_selection`.
34. Setelah game dimulai, room dikunci terhadap player baru.
35. Server memilih candidate letter dari playable letter pool.
36. Semua player harus menerima candidate letter authoritative yang sama.
37. Animasi huruf pada browser bersifat presentational saja dan tidak menentukan hasil random.
38. Hanya host yang dapat melakukan reshuffle.
39. Host dapat reshuffle berulang kali selama state masih `letter_selection`.
40. Reshuffle harus memilih candidate berbeda dari current candidate jika candidate lain masih tersedia.
41. Candidate yang ditolak melalui reshuffle tidak dianggap sebagai used letter permanen.
42. Ketika host menerima candidate, candidate tersebut menjadi `acceptedLetter`.
43. Accepted letter tidak boleh digunakan kembali pada ronde berikutnya dalam game yang sama.
44. Setelah host menerima huruf dan state berpindah ke `answering`, reshuffle tidak lagi diperbolehkan.

### F. Answering

45. Semua player menerima `acceptedLetter` yang sama.
46. Semua player melihat kategori yang sama dan dalam urutan yang sama.
47. Setiap player dapat memberikan satu jawaban per kategori.
48. Player boleh meninggalkan satu atau lebih jawaban kosong.
49. Jawaban memiliki panjang maksimum 80 karakter.
50. Selama answering, jawaban pemain bersifat rahasia.
51. Player tidak boleh melihat isi jawaban pemain lain sebelum reveal.
52. Host juga merupakan player dan mengikuti aturan answering yang sama.
53. Host tidak memiliki privilege untuk membaca jawaban rahasia.
54. Host hanya dapat melihat status submitted/belum submitted/offline-reconnecting untuk player lain.
55. Draft boleh disimpan server-side untuk membantu recovery setelah reconnect.
56. Draft belum dianggap sebagai jawaban final.
57. Player dapat mengubah draft selama submission belum final dan room masih `answering`.
58. Ketika player memilih Submit, submission menjadi final.
59. Setelah submit, jawaban tidak dapat diedit kembali.
60. Duplicate submit tidak boleh membuat duplicate submission atau score.
61. Jika player sudah submit lalu refresh/reconnect, status submitted harus tetap dipertahankan.

### G. Early Reveal

62. Host dapat mengakhiri answering meskipun belum semua player submit.
63. Jika masih terdapat unsubmitted player, host harus melihat warning sebelum Reveal dijalankan.
64. Warning harus menjelaskan bahwa jawaban yang belum di-submit akan memperoleh 0.
65. Hanya **submitted answers** yang dihitung ketika Reveal dimulai.
66. Draft yang belum di-submit tidak dihitung.
67. Jika player sedang mengetik tetapi belum submit ketika Reveal commit, seluruh kategori player tersebut dianggap unsubmitted dan mendapat 0 untuk ronde tersebut.
68. Setelah Reveal commit, submission set menjadi frozen.
69. Late submit setelah Reveal harus ditolak.

### H. Answer Normalization

70. Sistem menyimpan jawaban dalam dua bentuk: raw value dan normalized value.
71. Raw value digunakan untuk display.
72. Normalized value digunakan untuk matching.
73. Normalisasi MVP melakukan trim outer whitespace, lowercase, dan collapse repeated spaces.
74. `Jeruk`, `jeruk`, dan ` JERUK ` dianggap sama.
75. `Jambu` dan `Jambu Air` dianggap berbeda.
76. MVP tidak melakukan typo correction, fuzzy matching, stemming, synonym matching, semantic matching, AI validation, atau dictionary validation.

### I. Scoring

77. Scoring dihitung server-side.
78. Client tidak boleh menentukan atau mengirim nilai score authoritative.
79. Score dihitung per player per kategori.
80. Empty answer mendapat 0.
81. Unsubmitted answer mendapat 0.
82. Submitted non-empty normalized answer yang hanya muncul satu kali mendapat 50.
83. Submitted non-empty normalized answer yang muncul pada minimal dua player mendapat 100 untuk setiap player dalam kelompok tersebut.
84. Semua player harus menerima score authoritative yang sama.
85. Score suatu ronde tidak boleh berubah setelah Reveal selesai dihitung.

### J. Reveal

86. Hanya host yang dapat memulai Reveal.
87. Setelah Reveal dimulai, jawaban submitted player boleh dikirim kepada seluruh member room.
88. Reveal dilakukan per kategori.
89. Host mengontrol perpindahan dari kategori reveal saat ini menuju kategori berikutnya.
90. Player tidak dapat maju sendiri ke kategori berikutnya.
91. Semua client harus mengikuti `currentRevealIndex` authoritative yang sama.
92. Reveal dapat menampilkan grouping jawaban sama seperti `Kucing ×3`.
93. Visual seperti `PERFECT MATCH` boleh digunakan tanpa memberikan bonus score tambahan.
94. Setelah kategori terakhir selesai direveal, ronde berpindah ke `round_result`.

### K. Round Result

95. Semua player melihat score ronde.
96. Semua player melihat cumulative leaderboard.
97. UI harus membedakan round score dan total score.
98. Hanya host yang dapat memulai ronde berikutnya.
99. Player lain melihat state menunggu Game Master.
100. Pada ronde berikutnya, accepted letters ronde sebelumnya tidak tersedia lagi untuk selection.

### L. Final Result

101. Setelah ronde terakhir selesai, room berpindah ke `final_result`.
102. Semua player melihat final leaderboard yang sama.
103. MVP tidak menyediakan rematch dalam room yang sama.
104. Player dapat kembali ke launcher setelah game selesai.

### M. Player Disconnect dan Reconnect

105. Refresh browser tidak boleh membuat duplicate player.
106. Anonymous identity harus dapat digunakan untuk menghubungkan kembali browser dengan player membership yang sudah ada.
107. Reconnect selalu menggunakan authoritative room state sebagai sumber kebenaran.
108. Client tidak boleh memulihkan layar hanya berdasarkan local navigation history.
109. Refresh saat lobby harus mengembalikan player ke lobby.
110. Refresh saat `answering` harus mengembalikan player ke current round.
111. Draft yang sudah berhasil tersimpan dapat dipulihkan jika state masih `answering`.
112. Refresh setelah submit harus mengembalikan player dalam state submitted.
113. Refresh saat `reveal` harus langsung membuka current reveal category.
114. Refresh saat `round_result` harus membuka leaderboard current.
115. Player yang disconnect tidak langsung dihapus dari room.
116. Score yang sudah diperoleh player offline tidak dihapus.
117. Jika player tetap offline pada ronde baru dan tidak submit, ia mendapatkan 0 untuk ronde tersebut.

### N. Host Disconnect

118. Refresh browser host tidak menghilangkan host role.
119. Host disconnect tidak langsung menutup room.
120. Player lain melihat informasi bahwa Game Master sedang offline/reconnecting.
121. Ketika host reconnect dengan identity yang sama, host control dipulihkan.
122. Tidak ada automatic host migration pada MVP.
123. Tidak ada automatic host election.
124. Jika host tidak kembali, game dapat tetap menunggu sampai room expired.

### O. Failure Behavior

125. Database authoritative state tetap menjadi source of truth jika realtime notification gagal.
126. Realtime tidak boleh menjadi satu-satunya penyimpan state.
127. Setelah realtime reconnect, client mengambil authoritative snapshot terbaru.
128. Jika event version lebih lama daripada client version, event dapat diabaikan.
129. Jika client mendeteksi version gap, client melakukan resync snapshot.
130. Jika command request timeout dan hasil tidak diketahui, client harus memeriksa authoritative snapshot sebelum menyimpulkan command gagal.
131. Idempotent retry tidak boleh menyebabkan duplicate mutation.
132. Database/service outage harus menghasilkan user-facing error yang sederhana, bukan stack trace.
133. MVP tidak mendukung offline gameplay.

---

## Implementation Decisions

### 1. Product Architecture

Aplikasi menggunakan pendekatan **feature-based modular monolith**.

Shared Room Infrastructure:
- room creation
- room membership
- anonymous identity
- host identity
- reconnect
- presence
- room lifecycle

ABC 5 Dasar:
- categories
- rounds
- letter selection
- reshuffle
- answering
- reveal
- scoring

Game-specific logic tidak boleh dipindahkan ke generic abstraction tanpa kebutuhan nyata dari game kedua. Tidak dibuat `GameEngine` generik pada MVP.

### 2. Selected Technology Direction

**Application**
- Next.js App Router
- React
- TypeScript
- Tailwind CSS

**Hosting**
- Vercel

**Backend platform**
- Supabase

**Supabase capabilities**
- PostgreSQL
- Anonymous Auth
- Realtime Broadcast
- Presence

**Architectural model**

```text
Browser
   ↓
validated command
   ↓
server authorization
   ↓
atomic authoritative database mutation
   ↓
Postgres state
   ↓
realtime notification
   ↓
authoritative snapshot synchronization
```

No custom WebSocket server is required for MVP.

### 3. Server-Authoritative Game State

Postgres is the authoritative source of room status, host, current round, candidate letter, accepted letter, categories, player membership, submissions, answers, score, reveal index, and leaderboard.

Client state only controls presentation and temporary input.

**Important design rule:** if the browser refreshes at any point, authenticated identity plus the authoritative room snapshot must be sufficient to reconstruct the correct screen.

### 4. Room State Machine

```text
LOBBY
  ↓ host starts game

LETTER_SELECTION
  ↺ host may reshuffle

  ↓ host accepts letter

ANSWERING

  ↓ host reveals

REVEAL

  ↓ final category revealed

ROUND_RESULT

  ├── next round → LETTER_SELECTION
  └── last round → FINAL_RESULT

FINAL_RESULT
  ↓
CLOSED / EXPIRED
```

Canonical state values:
- `lobby`
- `letter_selection`
- `answering`
- `reveal`
- `round_result`
- `final_result`
- `closed`

### 5. Round Model

Each round is preserved as an entity instead of overwriting a single mutable room-round state.

Conceptual fields:
- id
- roomId
- roundNumber
- status
- candidateLetter
- acceptedLetter
- rejectedLetters
- revealIndex
- startedAt
- revealedAt
- completedAt

### 6. Letter Selection

Candidate pool is conceptually:

```text
playable letters
-
letters accepted in prior rounds
-
rejected candidates in the current selection cycle
-
current candidate when reshuffling
```

Rejected candidates are temporary for that round's selection process. Accepted letters become unavailable to future rounds.

### 7. Playable Letter Pool

MVP uses a curated playable-letter pool. Exact initial production pool has not been finalized. Earlier exploration suggested excluding unusually difficult letters such as Q, X, and Z, but the final list remains an explicit implementation/configuration decision.

### 8. Identity Model

Anonymous authentication represents technical browser identity and is distinct from room membership.

```text
Anonymous Auth User
        │
        ├── Player in Room A
        └── Player in Room B
```

Display name is room-scoped, not global identity.

### 9. Conceptual Data Model

Core entities:
- Room
- Player
- Category
- Round
- Submission
- Answer

Relationships:

```text
Room 1 ── N Player
Room 1 ── N Category
Room 1 ── N Round
Round 1 ── N Submission
Player 1 ── N Submission
Submission 1 ── N Answer
Category 1 ── N Answer
```

### 10. Room Data

Conceptual fields:
- id
- code
- game_type
- status
- host_player_id
- total_rounds
- current_round_number
- current_reveal_index
- version
- created_at
- updated_at
- expires_at

`game_type` for MVP: `abc_five_basics`.

### 11. Player Data

Conceptual fields:
- id
- room_id
- auth_user_id
- display_name
- normalized_name
- is_host / host relation
- connection_status
- total_score
- joined_at
- last_seen_at

Required logical uniqueness:
- room + normalized player name
- preferably room + authenticated user

### 12. Category Data

Conceptual fields:
- id
- room_id
- name
- normalized_name
- sort_order

Logical uniqueness: room + normalized_name.

### 13. Submission Data

One submission exists per round + player.

Status:
- draft
- submitted

Submitted state is immutable.

### 14. Answer Data

Conceptual fields:
- submission_id
- category_id
- raw_value
- normalized_value
- score

Logical uniqueness: submission + category.

### 15. Command Model

Representative command vocabulary:
- `room.create`
- `room.join`
- `game.start`
- `letter.reshuffle`
- `letter.accept`
- `answer.update_draft`
- `answer.submit`
- `round.reveal`
- `reveal.next_category`
- `round.next`
- `room.sync`

Exact transport/URL naming may change without violating the spec as long as behavior and authorization remain equivalent.

### 16. Command Guards

Every state-changing command validates:
- authenticated actor
- room membership
- actor permission
- expected current state
- current round
- relevant optimistic version / expected value

Representative matrix:

| Command | Required State | Actor |
|---|---|---|
| room.join | lobby | authenticated anonymous user |
| game.start | lobby | host |
| letter.reshuffle | letter_selection | host |
| letter.accept | letter_selection | host |
| answer.update_draft | answering | current player |
| answer.submit | answering | current player |
| round.reveal | answering | host |
| reveal.next_category | reveal | host |
| round.next | round_result | host |

### 17. Atomic Mutations

Concurrency-sensitive game transitions must be atomic, including:
- join membership creation
- start game
- reshuffle candidate
- accept letter
- submit answer
- reveal round
- advance reveal
- advance round

Multi-step mutation must either commit completely or leave authoritative state unchanged.

### 18. Optimistic State Protection

Room maintains an incrementing `version`.

Authoritative mutation increments this value. Commands that may be executed from stale clients should include enough expectation information to reject outdated actions.

Examples:
- expected room version
- expected current round
- expected candidate letter

### 19. Realtime Model

Realtime is a notification/synchronization mechanism, not authoritative persistence.

Selected model:

```text
mutation
   ↓
database commit
   ↓
realtime notification
   ↓
client authoritative snapshot refresh/update
```

Use Broadcast for room change notification and Presence for online/offline participant state.

### 20. Snapshot Model

Preferred synchronization model:

> Commands + authoritative snapshot + lightweight realtime invalidation/state events.

On initial room load, refresh, reconnect, room version gap, or uncertain command outcome, client retrieves a sanitized authoritative snapshot.

### 21. Sanitized Snapshot

During `answering`, a player may receive:
- room state
- categories
- accepted letter
- current round
- players
- submitted flags
- own draft/submission

They must not receive:
- another player's raw answer
- another player's normalized answer
- score preview
- answer groups

After state becomes `reveal`, submitted answers and scores for the revealed round may become visible to room members.

### 22. Reconnect

```text
connection restored
       ↓
restore anonymous auth identity
       ↓
restore room membership
       ↓
fetch authoritative snapshot
       ↓
subscribe realtime
       ↓
render current state
```

### 23. Failure Semantics

**Database succeeds, realtime fails:** database remains authoritative.

**Command timeout:** client checks authoritative state before deciding whether retry is necessary.

**Duplicate command:** must not duplicate logical effects.

**Concurrent submit and reveal:** ordering is determined transactionally. If submission commits first, it is included. If reveal commits first, submission is rejected.

### 24. Domain Errors

Stable domain-level errors should include:
- `ROOM_NOT_FOUND`
- `ROOM_FULL`
- `ROOM_EXPIRED`
- `GAME_ALREADY_STARTED`
- `NOT_ROOM_MEMBER`
- `NOT_HOST`
- `INVALID_STATE`
- `STALE_STATE`
- `PLAYER_NAME_TAKEN`
- `INVALID_CATEGORY`
- `SUBMISSION_LOCKED`
- `ROUND_ALREADY_REVEALED`
- `LETTER_ALREADY_USED`
- `RATE_LIMITED`
- `SERVICE_UNAVAILABLE`

Internal provider/database errors must not be exposed directly to users.

---

## Security and Trust Boundaries

### 25. Client Trust

Every browser is untrusted, including the host browser.

The absence of a UI button does not constitute authorization.

### 26. Trust Boundary

```text
UNTRUSTED
Browser
React
localStorage
DevTools
     │
     ▼
SERVER TRUST BOUNDARY
authentication
membership validation
authorization
input validation
state guards
     │
     ▼
AUTHORITATIVE
PostgreSQL
game state
submissions
answers
scores
```

### 27. Server-Only Authority

Client must never be authoritative for:
- host role
- room status
- current round
- accepted letter
- used letters
- reveal index
- submitted state
- another player's identity
- score
- leaderboard

### 28. Authentication and Authorization

All protected game operations require an authenticated anonymous identity.

Authorization sequence:

```text
authenticated?
   ↓
room member?
   ↓
authorized actor?
   ↓
valid state?
   ↓
execute mutation
```

### 29. Secret Answer Security

Before `reveal`:
- player may read own draft
- player may read own submitted state
- room members may know whether another player has submitted
- no room member, including host, may retrieve another player's answer

Secret answers must not merely be hidden by CSS/React; they must not be present in client-visible data at all.

### 30. Row Level Security

RLS remains enabled as defense in depth.

Browsers cannot freely update room state, another player's data, host privileges, or score.

Before reveal, answer content is owner-only. After reveal, permitted room members may read revealed answers.

### 31. User-Generated Content

Player name, category name, and answer are plain text only.

No HTML, Markdown, rich text, or unsafe raw HTML rendering.

### 32. Data Minimization

MVP does not collect:
- email
- phone
- birthday
- precise location
- contact list
- permanent profile

### 33. Logging

Operational logs may contain:
- room id
- player id
- command
- room version
- state before/after
- error code
- duration

Logs should not normally contain answer text, auth tokens, JWTs, or service credentials.

### 34. Abuse Protection

Public MVP should provide basic rate limiting around:
- room creation
- repeated failed joins
- anonymous identity creation where applicable
- excessive game commands

Exact thresholds remain implementation decisions.

### 35. Room Code

Room code is a discoverability mechanism, not authentication.

Required characteristics:
- short enough to type
- case-insensitive
- sufficient entropy
- collision checked
- generated server-side

Exact production format remains unresolved.

### 36. Room Lifecycle / Retention

Game rooms are temporary.

Selected direction:

```text
last meaningful activity
        ↓
expiry window
        ↓
eligible for cleanup
```

A 24-hour expiry after final/last activity is the recommended initial MVP policy.

---

## Testing Decisions

### 37. Primary Testing Seam

Primary seam:

> **Authenticated game commands + sanitized authoritative room snapshot**

Tests should exercise authorization, state transitions, concurrency rules, membership, secret-answer filtering, scoring, and reconnect behavior through this stable boundary.

### 38. Secondary Testing Seam

Critical multiplayer synchronization is verified through browser-level end-to-end tests using multiple independent browser contexts:
- Browser A = Host
- Browser B = Player 2
- Browser C = Player 3

### 39. Unit-Level Pure Logic Tests

Test:
- answer normalization
- score grouping/calculation
- available-letter calculation
- category/name normalization

### 40. State Transition Tests

Must verify rejected and successful transitions such as:
- non-host start rejected
- host reshuffle during letter selection accepted
- reshuffle during answering rejected
- late submit during reveal rejected
- accepted letter unavailable in next round

### 41. Concurrency Tests

Must include:
- submit versus reveal
- duplicate reveal
- duplicate submit
- duplicate next round
- stale accept-letter command

### 42. Security Tests

At minimum:
- non-host cannot start
- non-host cannot reshuffle
- non-host cannot accept candidate
- non-host cannot reveal
- player cannot modify another player's submission
- player cannot modify score
- player cannot make themselves host
- player cannot join started room
- player cannot retrieve another player's answer before reveal
- expired room cannot be joined
- raw HTML is rendered as text
- server/service credentials do not appear in browser bundle

### 43. Reconnect Tests

Required:
- lobby refresh preserves identity
- answering refresh restores draft
- refresh after submit preserves lock
- reconnect during reveal lands on current reveal category
- reconnect during round result shows current leaderboard
- reconnect after round advance enters current round
- host refresh preserves host privilege

### 44. Core End-to-End Acceptance Scenario

MVP is not complete until:

1. Host opens application.
2. Host creates ABC 5 Dasar.
3. Configuration uses 3 rounds: Buah, Hewan, Negara.
4. Room code is generated.
5. At least one additional player joins.
6. Total player count is between 2 and 8.
7. Host starts game.
8. All connected clients receive the same candidate letter.
9. Host reshuffles at least once.
10. All clients receive the same new candidate.
11. Host accepts the letter.
12. All players see the same accepted letter.
13. Players enter answers.
14. At least one matching-answer group is produced.
15. At least one unique answer is produced.
16. At least one blank or unsubmitted case is exercised.
17. At least one player refresh/reconnect case is exercised.
18. Hidden answers remain inaccessible before Reveal.
19. Host triggers Reveal.
20. Matching answers receive 100.
21. Unique answers receive 50.
22. Empty/unsubmitted answers receive 0.
23. All clients reveal the same category index.
24. Host advances reveal categories.
25. All clients show identical round results.
26. Accepted letter cannot appear again during future round selection.
27. Three rounds are completed.
28. All clients show the same final leaderboard.

### 45. Reliability Acceptance

A normal 2–8 player game with 3–5 rounds and 2–8 categories must complete without:
- duplicate players
- duplicate submissions
- duplicate scores
- inconsistent accepted letters
- inconsistent reveal index
- inconsistent leaderboard
- stuck transition
- answer leakage before reveal

### 46. Mobile Acceptance

At minimum:
- usable at approximately 360px viewport width
- no horizontal scroll for core UI
- no critical hover-only interaction
- inputs remain usable with mobile keyboard
- primary actions comfortably tappable
- accepted letter visually prominent
- leaderboard readable
- no manual zoom required

### 47. Accessibility Baseline

At minimum:
- semantic buttons
- labelled form controls
- essential keyboard navigation
- status not communicated using color alone
- reconnect/loading states include text
- acceptable contrast
- reduced-motion preference keeps letter selection usable

### 48. Browser Scope

MVP targets current versions of:
- Chrome mobile
- Safari iOS
- Chrome desktop
- Edge desktop

Legacy browser compatibility is not required.

---

## Out of Scope

### Product
- multiple playable games
- automatic recommendation of games
- public matchmaking
- spectator mode
- chat
- friends system
- achievements
- progression system
- global leaderboard
- permanent player profiles
- permanent match history
- monetization
- rematch in the same room

### Authentication
- email/password signup
- social login UI
- permanent user accounts

### ABC 5 Dasar Gameplay
- timer
- AI answer validation
- dictionary validation
- fuzzy matching
- typo correction
- synonym matching
- semantic answer matching
- score multiplier
- combo system
- host validation of answer correctness
- voting for answer validity

### Multiplayer
- mid-game joining
- waiting list
- automatic host migration
- host election
- offline gameplay

### Architecture
- generic GameEngine
- plugin architecture for games
- microservices
- custom WebSocket infrastructure
- Redis
- message broker
- event-sourcing architecture
- GraphQL requirement
- Redux requirement

---

## Further Notes

### A. Product Vision Beyond MVP

```text
Party Game Launcher
│
├── ABC 5 Dasar
├── Game #2
├── Game #3
└── ...
```

Game #2 must drive any future abstraction.

> Extract shared abstractions only after a second real game demonstrates that the behavior is genuinely shared.

### B. Core Product Hypothesis

> Players enjoy trying to predict answers their friends will also choose, followed by a synchronized reveal showing who thought alike.

### C. MVP Success Signal

A successful playtest should demonstrate:
- 2–8 users join quickly
- players understand 100 / 50 / 0 scoring without repeated explanation
- shared answers generate visible social reactions
- a complete 3–5 round game can finish without facilitator confusion
- mobile interaction does not materially interfere with gameplay

### D. Known Unresolved Implementation Decisions

The following details have intentionally not been guessed:

1. exact production playable-letter list
2. exact room-code format and entropy
3. exact anonymous-session recovery details after browser storage is manually cleared
4. exact rate-limit thresholds
5. exact reconnect grace/status timing
6. exact Supabase region/project configuration
7. exact database cleanup scheduler
8. exact UI design system/visual identity
9. exact animation implementation for letter selection/reveal
10. exact API route names
11. exact RPC/function names
12. exact test framework versions

### E. Implementation Constraint

Implementation should prioritize the smallest architecture that satisfies this specification.

Desired implementation:

> **Next.js + TypeScript + Supabase + Vercel, implemented as a feature-oriented modular monolith with server-authoritative multiplayer state.**

### F. Definition of Ready

This specification is ready to be decomposed into implementation work because it defines:
- product objective
- actors
- room lifecycle
- player lifecycle
- state machine
- letter reshuffle behavior
- answer lifecycle
- scoring
- reveal behavior
- reconnect behavior
- failure semantics
- trust boundaries
- authorization rules
- data model
- command boundaries
- realtime synchronization model
- architectural constraints
- acceptance criteria
- explicit non-goals
- known unresolved implementation details

The next activity should be **implementation planning/task decomposition**, not additional product discovery, unless implementation exposes a genuine contradiction or missing behavior that materially affects the game.
