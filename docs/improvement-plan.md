# WIPS Office — 코드베이스 개선 실행 계획 (`improvement-plan.md`)

작성일: 2026-11-27  
기준 문서: [AGENTS.md](file:///Users/kangseokgyu/workspace/WIPS-Office/AGENTS.md) · [SPEC.md](file:///Users/kangseokgyu/workspace/WIPS-Office/SPEC.md) · [snapshot-contract.md](file:///Users/kangseokgyu/workspace/WIPS-Office/contracts/snapshot-contract.md) · [pwa-release-decisions.md](file:///Users/kangseokgyu/workspace/WIPS-Office/docs/pwa-release-decisions.md)

이 문서는 `REF-1`~`REF-5` 리팩터링 이후 코드베이스 전반을 점검하여 확인한 보안·파서 엣지 케이스, 외부 링크 호스트 불일치, 상태 필터·전광판 정합성, Notion API 폴링 비용, 커스텀 번들러 견고성, CI·서버 보안 헤더·저장소 위생 개선점을 **독립적이고 검증 가능한 6개 작업 단위(`IMP-1`~`IMP-6`)**로 분해한 실행 계획이다.

---

## 1. 공통 실행 및 보안 불변식

1. **외부 런타임 의존성 제로**: Node.js 20 이상(권장 22) 내장 모듈만 사용하며 외부 npm 런타임 패키지를 추가하지 않는다.
2. **Zero-Data & Zero-Secret 불변식**: `.env`, `NOTION_TOKEN`, `wips-data.json`, 실제 Data Source UUID 및 페이지 URL은 절대 커밋하거나 `dist/` 번들에 포함하지 않는다.
3. **DOM XSS 방어 유지**: 모든 UI 코드는 `document.createElement`, `textContent`, `replaceChildren`만 사용하며 `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `eval`, `new Function`을 금지한다.
4. **생성 산출물 동기화**: `src/` 또는 `lib/`를 수정한 뒤에는 반드시 `node scripts/sync-office.mjs`를 실행하고 `node scripts/sync-office.mjs --check`로 `index.html` 및 `wips-office.html` 일치 여부를 검증한다.
5. **표준 검증 게이트**: 각 작업 단위 완료 시 아래 검증 명령을 모두 통과해야 한다.
   ```bash
   node scripts/sync-office.mjs --check && node --test && node scripts/build-pages.mjs && node scripts/verify-dist.mjs
   ```
6. **정책 준수**: [AGENTS.md](file:///Users/kangseokgyu/workspace/WIPS-Office/AGENTS.md)에 따라 사용자가 명시적으로 요청하지 않는 한 강제 git 워크트리 분리나 PR 자동 생성 절차를 실행하지 않고, 요청된 범위만 정밀하게(`Surgical Changes`) 수정한다.

---

## 2. 사전 결정 및 확인 사항

아래 항목은 구현 전 사용자 확인이 필요하거나 권장 기본값으로 진행할 수 있는 설계 선택지다.

| 항목 | 현재 동작 / 문제 | 권장 기본값 | 대안 |
| --- | --- | --- | --- |
| **`상태: 완료` 필터 동작 (`IMP-2`)** | 드롭다운에 `완료` 옵션이 있으나 `employeeTasks`·`unassignedTasks`가 `task.status !== "완료"`를 항상 제외하고 `KANBAN_LANES`에도 완료 레인이 없어 상단 요약 건수와 달리 하단 보드가 항상 0건으로 표시됨 | **[확정 및 구현 완료 — 방향 A (PR #6 `ddb8f56`, Pages 게시 완료)]** 기본 상태(`전체 상태` 및 미완료 상태)에서는 기존처럼 미완료 일감만 표시하고, `filters.status === "완료"`를 명시 선택한 경우에만 완료 일감을 반환·표시 | 상태 드롭다운에서 `완료` 옵션을 제거하거나, 별도 "완료 포함" 토글로 분리 |
| **Notion 링크 스킴 정책 (`IMP-1`)** | `safeNotionUrl`은 `*.notion.so`를 허용하나 `outerHostBridge`는 `["app.notion.com", "notion.so", "www.notion.so"]`만 허용해 커스텀 도메인이 무시됨. 또한 모든 링크를 `notion://`으로 치환해 앱 미설치 환경에서 열리지 않음 | `outerHostBridge`의 호스트 검증을 `safeNotionUrl`과 동일하게(`*.notion.so` 포함) 즉시 일치시키고, 기존 `notion://` 변환 테스트 계약은 유지 | Notion 앱 미설치 환경 호환을 위해 `https://` 직접 열기 또는 사용자 설정 토글 제공 |
| **모바일 `석규` 스프라이트 (`IMP-2`, 선택)** | `office.css` `@media (max-width: 620px)`에서 5명 중 `석규`만 `--agent-mobile-*` 오버라이드가 없음(`sprites.css`에도 `--agent-mobile-seok` 미정의) | 현행 데스크톱 스프라이트 축소 표시가 의도된 디자인이면 유지 | 모바일 전용 스프라이트 에셋 추가 시 함께 매핑 |
| **배경 이미지 압축 (`IMP-6`, 선택)** | `src/office/sprites.css`의 `--hq-room-bg` 단일 Base64 PNG가 약 163KB(`dist/index.html`의 약 44%)를 차지함 | 픽셀 아트의 시각적 손실이 전혀 없는 무손실(lossless) PNG 재압축만 선택 적용하거나 현행 유지 | WebP 데이터 URL 변환 (구형 환경 호환성 확인 필요) |

---

## 3. 작업 간 의존성 및 실행 순서

### 3.1 의존성 그래프

```mermaid
flowchart TD
    IMP1["IMP-1: 내장 JSON 이스케이프 & *.notion.so 링크 브릿지"]
    IMP2["IMP-2: 완료 필터 보드 정합성 & 전광판 고유 키 & lang=ko"]
    IMP3["IMP-3: Notion last_edited_time 체크리스트 증분 캐시"]

    IMP4["IMP-4: 폴링 일원화 & visibilitychange/오프라인 제어"]
    IMP5["IMP-5: 번들러·브릿지 토크나이저 보강 & 레거시 정리"]
    IMP6["IMP-6: 서버 CSP 헤더 & CI PR 게이트 & .gitignore 정비"]

    IMP3 --> IMP4
    IMP1 --> IMP5
    IMP2 --> IMP5
    IMP4 --> IMP6
    IMP5 --> IMP6
```

### 3.2 의존성 요약표

| 작업 | 한 줄 요약 | 우선순위 | 상태 | 주요 대상 파일 | 선행 작업 |
| --- | --- | --- | --- | --- | --- |
| **IMP-1** | 내장 JSON `<` 이스케이프 및 `*.notion.so` 외부 링크 브릿지 수정 | 높음 | 완료 (PR #7 `eeedcee`, Pages 게시 완료) | `scripts/bundle-office.mjs`, `scripts/sync-office.mjs`, `src/shell/host-bridge.js` | 없음 (Wave 1) |
| **IMP-2** | `완료` 상태 필터 보드 정합성, 전광판 고유 키 매칭, `lang="ko"` 보완 | 중간 | 완료 (완료 필터 PR #6 + 전광판 고유 키·lang=ko) | `src/office-model.mjs`, `src/office-renderer.mjs`, `src/shell/index.template.html`, `scripts/sync-office.mjs` | 없음 (Wave 1) |
| **IMP-3** | `last_edited_time` 기반 Notion 체크리스트 증분 캐시 도입 | 중간 | 완료 | `lib/notion-client.mjs`, `lib/snapshot-schema.mjs`, `contracts/snapshot-contract.md`, `server.mjs`, `src/session-controller.mjs` | 없음 (Wave 1) |
| **IMP-4** | 폴링 타이머 일원화 및 `visibilitychange`·오프라인 폴링 제어 | 중간 | 대기 | `src/session-controller.mjs`, `src/office-app.mjs`, `tests/session-controller.test.mjs` | IMP-3 (Wave 2) |
| **IMP-5** | 커스텀 번들러·브릿지 구문 스캐너 보강 및 `REF-5` 잔여 데드 코드 정리 | 낮음~중간 | 대기 | `scripts/bundle-office.mjs`, `scripts/sync-office.mjs`, `src/office/office.css`, `src/shell/codex-host.css`, `src/seating-store.mjs` | IMP-1, IMP-2 (Wave 2) |
| **IMP-6** | `server.mjs` 정적 CSP 헤더, CI `pull_request` 게이트, `.gitignore` 정비 | 낮음~중간 | 대기 | `server.mjs`, `.github/workflows/deploy-pages.yml`, `.gitignore`, `server.test.mjs`, `tests/deploy-workflow.test.mjs` | IMP-4, IMP-5 (Wave 3) |

---

## 4. 작업별 상세 명세

### `IMP-1` — 내장 JSON `<` 이스케이프 및 `*.notion.so` 외부 링크 브릿지 수정

- **우선순위**: 높음
- **선행 의존성**: 없음
- **대상 파일**:
  - `scripts/bundle-office.mjs`
  - `scripts/sync-office.mjs`
  - `src/shell/host-bridge.js`
  - `tests/bundle-office.test.mjs`, `tests/sync-office.test.mjs` (단위 테스트 추가)
- **문제 원인**:
  1. `scripts/bundle-office.mjs` (`buildOfficeHtml`, L151) 및 `scripts/sync-office.mjs` (`injectEmptySnapshot`, L74-L78)가 `<script type="application/json" id="wips-office-data">` 내부에 `JSON.stringify` 결과를 `<` 이스케이프 없이 삽입한다. 일감 제목이나 텍스트 필드에 `</script>`가 포함되면 HTML 파서가 스크립트 태그를 조기 종료하며, `SRCDOC_CSP`가 `script-src 'unsafe-inline'`을 허용하므로 스크립트 인젝션 또는 부팅 오류로 이어질 수 있다(`src/shell/host-bridge.js` L448은 이미 `.replaceAll("<", "\\u003c")`를 적용 중).
  2. `src/office-model.mjs` (`safeNotionUrl`, L65)는 `*.notion.so` 커스텀 워크스페이스 도메인을 허용하지만, `src/shell/host-bridge.js` (`outerHostBridge`의 `open-external`, L390-L398)는 `["app.notion.com", "notion.so", "www.notion.so"]`만 허용해 커스텀 서브도메인 링크 클릭이 조용히 무시된다.
- **구체적 변경 사항**:
  - [x] `bundle-office.mjs`와 `sync-office.mjs`의 `<script type="application/json" id="wips-office-data">` 직렬화 경로에 공통 헬퍼(예: `serializeJsonForHtmlScript`)를 적용해 `JSON.stringify(value, null, 2).replaceAll("<", "\\u003c")`를 일관되게 수행한다.
  - [x] `src/shell/host-bridge.js`의 `notion:` 호스트 검증을 `safeNotionUrl`과 동일하게 `url.hostname === "app.notion.com" || url.hostname === "notion.so" || url.hostname.endsWith(".notion.so")` (`url.port === ""`, `username === ""`, `password === ""` 유지)로 통일한다.
  - [x] 변경 후 `node scripts/sync-office.mjs`로 `wips-office.html`과 `index.html`을 동기화한다.
- **검증**:
  - [x] `</script><script>window.__xss=1</script>`를 제목에 포함한 스냅샷으로 `buildOfficeHtml` 및 `buildShellIndexHtml`을 실행했을 때 태그 조기 종료가 발생하지 않고 `JSON.parse`로 원본 문자열이 복원되는 테스트 추가.
  - [x] `outerHostBridge`가 `notion://team-space.notion.so/task-123` 클릭 메시지를 허용하고 비허용 스킴/포트/자격증명 URL은 차단하는지 테스트 추가.
- **완료 조건**: 표준 검증 게이트 통과 및 `dist/index.html` 내부 JSON 이스케이프/호스트 브릿지 테스트 녹색 확인.

---

### `IMP-2` — `완료` 상태 필터 보드 정합성, 전광판 고유 키 매칭, 문서 언어(`lang="ko"`) 보완

- **우선순위**: 중간
- **선행 의존성**: 없음
- **대상 파일**:
  - `src/office-model.mjs`
  - `src/office-renderer.mjs`
  - `src/shell/index.template.html`
  - `scripts/sync-office.mjs`
  - `wips-office.test.mjs`, `tests/sync-office.test.mjs`
- **문제 원인**:
  1. `src/office/office.template.html` (L77) 상태 `<select>`에 `완료` 옵션이 존재하고 `summary()` (L276-L288)는 완료 일감 건수를 집계하지만, `employeeTasks` (L290-L292)와 `unassignedTasks` (L294-L296)가 `task.status !== "완료"`를 무조건 제외하고 `KANBAN_LANES` (L3-L7)에도 완료 레인이 없어 `상태: 완료` 선택 시 보드가 항상 0건으로 표시된다.
  2. `src/office-renderer.mjs` (`createKanbanCard` L41, `renderBillboard` L361)에서 전광판 스텝 카드 클릭 시 `card.dataset.taskTitle === item.title`로 비교해 동일 제목 일감이 존재할 때 첫 번째 카드만 하이라이트된다.
  3. `src/shell/index.template.html` (L2) 및 `scripts/sync-office.mjs` (L137)의 루트 문서가 `<html lang="en" data-visualize-standalone>`으로 선언되어 한국어 UI와 맞지 않는다.
- **구체적 변경 사항**:
  - [x] `employeeTasks(owner, filters)`와 `unassignedTasks(filters)`에서 `filters?.status === "완료"`일 때만 완료 일감을 포함하도록 분기하고, `groupTasksByLane(tasks)`에 전용 `완료` 레인(`DONE_KANBAN_LANE`)을 분리하며 `computeScheduleGauge`·선택 안내 문구·반응형 그리드 스타일을 정합화한다 (`representativeTask`와 `billboardView`의 활성 집계는 기존 미완료 기준 유지). — *방향 A 확정, PR #6 (`ddb8f56`) 병합 및 GitHub Pages 게시 완료*
  - [x] `billboardView`의 `scheduleTasks` 항목에 `taskKey`(`extractTaskId(task) || task.id || task.url || task.title || ""`)를 포함하고, `createKanbanCard`에 `card.dataset.taskKey = details.taskKey`를 설정해 전광판 클릭 시 `taskKey` 우선 매칭(`taskTitle` 폴백)으로 변경한다.
  - [x] `src/shell/index.template.html` 및 `scripts/sync-office.mjs`의 `<html lang="en" ...>`을 `<html lang="ko" ...>`로 변경하고 `sync-office.mjs`로 HTML을 재생성한다.
- **검증**:
  - [x] `wips-office.test.mjs`에 `상태: 완료` 필터 선택 시 직원 보드 및 공용 게시판에 완료 일감이 표시되고, `전체 상태` 복귀 시 완료 일감이 다시 제외되는 테스트 추가 (`node --test` 92/92 통과).
  - [x] 동일 제목·서로 다른 ID를 가진 공용 일감 2건 중 두 번째 전광판 카드 클릭 시 정확한 카드에 `is-billboard-highlight` 클래스가 부여되는지 테스트 추가.
- **완료 조건**: `node --test` 및 `node scripts/sync-office.mjs --check` 통과.

---

### `IMP-3` — Notion 페이지 `last_edited_time` 기반 체크리스트 증분 캐시 도입

- **우선순위**: 중간
- **선행 의존성**: 없음
- **대상 파일**:
  - `lib/notion-client.mjs`
  - `lib/snapshot-schema.mjs`
  - `contracts/snapshot-contract.md`
  - `server.mjs`
  - `src/session-controller.mjs`
  - `tests/notion-client.test.mjs`, `server.test.mjs`, `tests/session-controller.test.mjs`
- **문제 원인**:
  - `lib/notion-client.mjs` (L493-L514)에서 `fetchNotionSnapshot`이 호출될 때마다 `status !== "완료"`인 모든 일감에 대해 `GET /v1/blocks/{id}/children`을 매번 다시 요청한다. 30초 자동 폴링 환경에서 일감 수에 비례해 불필요한 API 호출이 누적되며 Notion `429` Rate Limit 발생 가능성을 높인다.
- **구체적 변경 사항**:
  - [x] `mapNotionPage` (`lib/notion-client.mjs`, L38-L65)에 `lastEditedTime: typeof page?.last_edited_time === "string" ? page.last_edited_time : null` 필드를 추가한다.
  - [x] `lib/snapshot-schema.mjs` (`isValidTask`)와 `contracts/snapshot-contract.md`에 선택 필드 `lastEditedTime` (`string | null | undefined`)을 허용·문서화한다.
  - [x] `fetchNotionSnapshot`에 선택 옵션 `previousSnapshot = null`을 추가한다. `previousSnapshot.results`를 정규화 ID(`id.trim().replaceAll("-", "").toLowerCase()`) 기준 맵으로 색인하고, 현재 일감의 `lastEditedTime`이 비어 있지 않으며 이전 일감의 `lastEditedTime`과 일치하고 `Array.isArray(prevTask.checklist)`를 만족하면 블록 API를 호출하지 않고 기존 `checklist` 항목을 얕은 복사해 재사용한다.
  - [x] `server.mjs` (`loadSnapshot` 호출 시 `lastSnapshot` 전달)와 `src/session-controller.mjs` (메모리 내 최신 `lastSnapshot` 보관 및 `queryStaticNotion` 전달, `logout()` 시 즉시 `null` 초기화)에서 `previousSnapshot`을 연결한다.
- **검증**:
  - [x] `tests/notion-client.test.mjs`: `previousSnapshot` 전달 시 `last_edited_time`이 동일한 일감은 `/blocks/{id}/children` 요청이 생략되고, `last_edited_time`이 변경되었거나 신규 일감인 경우만 블록 API가 호출되는지 검증.
  - [x] `server.test.mjs` 및 `tests/session-controller.test.mjs`: 연속 2회 폴링 시 2회차에서 변경 없는 일감의 체크리스트가 보존되면서 블록 호출 수가 감소하는지 검증(로그아웃 후 재연결 시 캐시가 남지 않음도 확인).
- **완료 조건**: 기존 테스트 회귀 없이 증분 캐시 단위 테스트 및 `verify-dist.mjs` 통과.

---

### `IMP-4` — 폴링 타이머 일원화 및 `visibilitychange`·오프라인 폴링 제어

- **우선순위**: 중간
- **선행 의존성**: `IMP-3` 권장
- **대상 파일**:
  - `src/session-controller.mjs`
  - `src/office-app.mjs`
  - `tests/session-controller.test.mjs`
- **문제 원인**:
  1. 정적 모드는 `sessionController.startPolling()`으로 `pollTimerId`를 관리하는 반면, 로컬 모드는 `src/office-app.mjs` (L373-L375)에서 별도의 `window.setInterval`을 직접 등록해 폴링 수명주기가 이원화되어 있다.
  2. `src/session-controller.mjs` (`initStatic` L311-L317)에서 `navigatorObj?.onLine === false`인 초기 오프라인 분기에서도 `startPolling()`을 호출하여 오프라인 상태에서 30초마다 실패 요청을 반복한다.
  3. 브라우저 탭이 비활성(`document.visibilityState === "hidden"`)일 때도 30초 폴링이 계속 실행된다.
- **구체적 변경 사항**:
  - [ ] `createSessionController`에 `initLocal()` 메서드를 추가(또는 `startPolling()` 외부 노출 유지)하여 로컬 모드의 초기 `refresh()`와 30초 폴링 타이머도 단일 `pollTimerId`로 관리하고 `office-app.mjs`의 직접 `setInterval` 호출을 제거한다.
  - [ ] 오프라인 상태(`initStatic` 오프라인 분기 및 `handleOffline()`)에서는 `stopPolling()`을 유지하여 불필요한 주기적 실패를 차단하고, `handleOnline()` 시 오프라인 배너를 지운 뒤 `refresh()` 및 `startPolling()`을 재개한다.
  - [ ] `visibilitychange` 이벤트 처리(`handleVisibilityChange()` 또는 컨트롤러 내부/앱 연결): `documentObj?.visibilityState === "hidden"`일 때는 `stopPolling()`을 호출하고, `"visible"`로 복귀 시 활성 세션(로컬 모드 또는 정적 `activeConnection` 존재)이고 오프라인이 아니면 즉시 `refresh()` 및 `startPolling()`을 수행한다.
- **검증**:
  - [ ] `tests/session-controller.test.mjs`에 로컬 모드 타이머 단일 등록, 오프라인 부팅/오프라인 전환 시 `fetch` 0회 유지, `hidden` → `visible` 전환 시 폴링 중지 및 즉시 갱신 재개 테스트 추가.
- **완료 조건**: `node --test`, `sync-office.mjs --check`, `verify-dist.mjs` 통과.

---

### `IMP-5` — 커스텀 번들러·브릿지 구문 스캐너 보강 및 `REF-5` 잔여 데드 코드 정리

- **우선순위**: 낮음~중간
- **선행 의존성**: `IMP-1`, `IMP-2` 권장
- **대상 파일**:
  - `scripts/bundle-office.mjs`
  - `scripts/sync-office.mjs`
  - `src/office/office.css`
  - `src/shell/codex-host.css`
  - `src/seating-store.mjs`
  - `tests/bundle-office.test.mjs`, `tests/sync-office.test.mjs`
- **문제 원인**:
  1. `scripts/sync-office.mjs` (`extractFunctionIife`, L30-L49)가 문자열·주석·정규식을 구분하지 않고 `{` / `}` 개수만 세어 함수 끝을 판정하고, `scripts/bundle-office.mjs` (`compactLines`, L86-L103)도 줄 단위 백틱 개수 홀짝으로 템플릿 리터럴을 추정해 주석이나 문자열 내부 기호에 취약하다.
  2. `scripts/sync-office.mjs` (`syncOfficeHtml`, L186-L215)에서 `--out`과 `--check` 옵션을 함께 전달할 때 `targetPath` 대신 루트 `index.html`을 읽어 비교한다.
  3. `REF-5` 이후 프로덕션에서 미사용인 `buildSyncedIndexHtml`(`sync-office.mjs` L81-L120), `injectBundledOfficeScript`(`bundle-office.mjs` L132-L140), 미사용 CSS 선택자(`.kanban-cards`, `.viz-controls > .form-label`), `seatingStore.syncEmployees`의 미사용 `employees` 매개변수(`seating-store.mjs` L44)가 잔존한다.
- **구체적 변경 사항**:
  - [ ] 문자열(`'`, `"`, `` ` ``, 백슬래시 이스케이프 및 `${...}` 보간 중괄호)과 주석(`//`, `/* ... */`) 상태를 추적하는 경량 JS 스캐너를 추가해 `extractFunctionIife`의 중괄호 매칭과 `compactLines`의 주석/빈 줄 제거에 적용한다.
  - [ ] `syncOfficeHtml`의 `check` 모드에서 `outPath`가 주어진 경우 `targetPath` 존재 여부 및 내용을 비교하도록 수정한다.
  - [ ] `tests/sync-office.test.mjs`와 `tests/bundle-office.test.mjs`의 호출을 현행 `buildShellIndexHtml` / `buildOfficeHtml` 기준으로 전환한 뒤, `buildSyncedIndexHtml`, `injectBundledOfficeScript`, 미사용 CSS 선택자(`.kanban-cards`, `.viz-controls > .form-label`), `syncEmployees` 미사용 매개변수를 정리한다.
- **검증**:
  - [ ] 주석과 문자열/템플릿 리터럴 내부에 비대칭 `{`, `}`, `` ` ``가 포함된 입력에 대한 번들러·추출기 단위 테스트 추가.
  - [ ] `--out <path> --check` 동작 단위 테스트 및 전체 `node --test`, `build-pages.mjs`, `verify-dist.mjs` 통과 확인.
- **완료 조건**: 모든 빌드·동기화·테스트 게이트 통과 및 `dist/index.html` 크기/보안 불변식 유지.

---

### `IMP-6` — 로컬 서버 CSP 응답 헤더, CI `pull_request` 검증 게이트, `.gitignore` 정비

- **우선순위**: 낮음~중간
- **선행 의존성**: `IMP-4`, `IMP-5` 이후 마감 권장 (개별 적용도 가능)
- **대상 파일**:
  - `lib/app-assets.mjs` (CSP 상수 단일화 시) 또는 `scripts/sync-office.mjs`
  - `server.mjs`
  - `.github/workflows/deploy-pages.yml`
  - `.gitignore`
  - `server.test.mjs`, `tests/deploy-workflow.test.mjs`
- **문제 원인**:
  1. `server.mjs` (L202-L207) 정적 파일 응답에 HTTP `Content-Security-Policy` 헤더가 없어 `/wips-office.html` 단독 접속 시 CSP가 적용되지 않는다.
  2. `.github/workflows/deploy-pages.yml` (L3-L6)에 `pull_request` 트리거와 명시적인 `node scripts/sync-office.mjs --check` 스텝이 없어 PR 단계에서 HTML 동기화 드리프트를 자동 차단하지 못한다.
  3. `.gitignore` (L1-L9)에 macOS `.DS_Store`와 로컬 에이전트 메타 디렉터리(`.antigravitycli/`, `.audit/`)가 누락되어 있다.
- **구체적 변경 사항**:
  - [ ] `OUTER_CSP`와 `SRCDOC_CSP` 상수를 `lib/app-assets.mjs`로 통합(또는 재내보내기 유지)하고, `server.mjs`의 정적 HTML 응답 시 `/`·`/index.html`에는 `OUTER_CSP`, `/wips-office.html`에는 `SRCDOC_CSP`를 `Content-Security-Policy` 헤더로 전송한다.
  - [ ] `.github/workflows/deploy-pages.yml`에 `pull_request` (`branches: ["main"]`) 트리거와 `node scripts/sync-office.mjs --check` 스텝을 추가하고, `upload-pages-artifact` 스텝 및 `deploy` 잡은 `if: github.event_name != 'pull_request'`로 분리해 PR에서는 빌드·테스트·보안 감사만 실행한다.
  - [ ] `.gitignore`에 `.DS_Store`, `.antigravitycli/`, `.audit/`를 추가한다(현재 이미 git에 추적된 파일이 없는지 확인 후 반영).
- **검증**:
  - [ ] `server.test.mjs`: `GET /` 및 `GET /wips-office.html` 응답에 기대한 `Content-Security-Policy` 헤더가 포함되는지 검증.
  - [ ] `tests/deploy-workflow.test.mjs`: `pull_request` 트리거, `node scripts/sync-office.mjs --check`, PR 시 배포 스킵 조건 검증.
- **완료 조건**: 전체 테스트 스위트(`node --test`), `sync-office.mjs --check`, `build-pages.mjs`, `verify-dist.mjs` 모두 통과.
