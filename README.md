# Macau Shuttle & Food Adventure — One Oasis Explorer

A zero-backend, single-file, mobile-first interactive transit + food explorer web app for **One Oasis Macau (金峰南岸)**, built on a **config-driven, pre-baked template** that can be replicated for any condominium, apartment residence, resort, or city neighborhood.

- **Live App (GitHub Pages):** https://1tommycheung.github.io/macau-shuttle-food-map/
- **Replicable Blueprint:** [`replicable-design-build-blueprint.md`](./replicable-design-build-blueprint.md)

## Key Features

- **Pre-Baked Real-Road Shuttle Routes (`T1`, `C1`, `M1/M2`):** Full-precision OSRM road polylines embedded directly into `APP_CONFIG` for instant rendering with zero runtime routing API calls.
- **Timezone-Locked & Weekday-Aware Countdown:** Locked to `Asia/Macau`, skips Mon–Fri express trips on weekends, and updates DOM text nodes cleanly every second without flickering.
- **21 Curated Macau Food Spots (with Cantonese Dishes):** Includes local Taipa & Peninsula gems (*Mou Sam 武三廣潮福粉麵食館*, *Wai Kei 威記牛什小食*, *PANPAN*, *Being Canteen*, *Tip Kei*, *3345 Coffee & Vinyl*) plus headline Cotai luxury buffets (*Hampton Court 漢普閣*, *Le Buffet 巴黎人*, *Spotlight 星滙餐廳*, *The Grand Buffet 自助山*).
- **Click-to-Play YouTube Facades:** Zero eager iframes on load, verified embeddable videos with `youtube-nocookie.com` and `strict-origin-when-cross-origin`.
- **Live GPS HUD & Gamified Foodie Passport:** Real-time Haversine nearest shuttle stop & nearest spot finder (over HTTPS) plus `localStorage`-saved stamps with safe two-tap reset.

## Replicating for Another Condo or City

See [`replicable-design-build-blueprint.md`](./replicable-design-build-blueprint.md) for the canonical `APP_CONFIG` data contract, build-time polyline pre-baking workflow, and multi-agent replication playbook.
