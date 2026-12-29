# Ultimatch — Web Edition (Solitaire, Pass & Play, & Online P2P)

A responsive web-based implementation of the **Ultimatch** card game (originally designed by Anne-Marie De Witt & Justin De Witt, published by Fireside Games), featuring **Solitaire**, **2–5 Player Pass & Play**, and **Zero-Backend Online Multiplayer** over WebRTC — hosted 100% statically on GitHub Pages.

## Play Online

Published via GitHub Pages at: **https://jasonrussell004.github.io/Ultimatch/**

## Game Modes

- **Solitaire (1 Player):** 5-row pyramid (15 cards), 13-card starting hand, 20-card draw pile. Keep both Ultimatch reward cards in hand; no alta-hand, trading, or passing.
- **Pass & Play (2–5 Players · Shared Device):** Full cooperative rules with an inline **Privacy Shield** that hides the active player's private hand between turns while keeping the public Pyramid and shared Alta-Hand visible for discussion.
- **Online Room (2–5 Players · Zero-Backend WebRTC):**
  - Host generates a 4-character Room Code and 1-tap shareable invite link (`?room=CODE`).
  - Runs 100% peer-to-peer via Trystero WebRTC with **strict private-hand sanitization** (each browser only receives the public board + its own hand).
  - **Simultaneous Alta-Hand Donations**, **Non-Verbal Trade Vibe Signals** (`🤷 Maybe`, `👍 Helpful`, `🔥 Trust me!`), and **Public Alta-Hand / Pyramid Card Pings** (right-click or tap `📍 Ping Card`).
  - **Refresh & Reconnect Safe:** Both guests and hosts automatically reclaim their room and seat after refreshing their browser.

## Official Rules & Difficulty Modifiers

- **Pyramid & Hands:** 5 rows (15 cards) for 1–3 players (`1p: 13`, `2p: 6`, `3p: 4`); 6 rows (21 cards) for 4–5 players (`4p: 5`, `5p: 4`).
- **Matching:** 1 card (same number or same color), or 2 cards (addition, subtraction, or strictly additive primary color mixing: `Red + Yellow = Orange`, `Yellow + Blue = Green`, `Red + Blue = Purple`).
- **★ ULTIMATCH!** Match both number and color with 2 cards to draw 2 cards (keep both in Solitaire; choose 1 for hand and 1 faceup for Alta-Hand in Multiplayer).
- **Difficulty Modifiers:** +1/+2 bonus starting Alta-Hand cards, 2 trades per turn, randomly remove 1 starting Alta-Hand card, or keep both Ultimatch cards in hand.

## Development & Testing

No build step is required — runs directly as static HTML, CSS, and ES modules.

```bash
# Run engine & online room protocol unit tests
npm test

# Serve locally
python3 -m http.server 8080
```
