# 꽃별체험학교

정적 사이트입니다. 프레임워크 없이 HTML, CSS, JavaScript만 사용합니다.

## 폴더

- `index.html` — 메인 페이지 (반죽 인터랙션)
- `about/` — 소개 페이지
- `programs/` — 체험 프로그램 아카이브
- `css/common.css` — 공통 스타일
- `css/style.css` — 메인 페이지 화면
- `js/main.js` — 공통 스크립트
- `js/config.js`, `js/dough.js` — 반죽 인터랙션
- `assets/dough-photo.jpg`, `assets/dough-mask.png`, `assets/dough-outline.png`, `assets/baked-grain.jpg` — 반죽 사진·마스크·외곽선·구운 결
- `assets/images/` — 이미지
- `assets/models/` — 앞으로 넣을 3D 반죽 모델
- `data/` — 프로그램 데이터. 목록은 `programs.json`에 추가합니다.
- `dough-standalone.html` — 반죽 데모 백업. 주소는 http://127.0.0.1:3000/dough-standalone.html

## 실행

`kkotbyeol-website` 폴더에서:

```bash
npm start
```

브라우저에서 http://127.0.0.1:3000 을 엽니다.

메인 페이지는 이 서버로 열어야 합니다. `index.html`을 파일로 직접 열면 반죽이 동작하지 않습니다. Three.js는 jsDelivr에서, 내비게이션 글꼴 Megazoid는 Adobe Fonts(`use.typekit.net/kob7syy.css`)에서 불러오므로 인터넷 연결이 필요합니다.

단축키: `1` TOUCH · `2` STAMP · `B` BAKE · `R` RESET · `Q`/`E` 또는 마우스 휠은 쿠키틀 회전.
