# scv-withduet

**한국어** · [English](README.en.md)

Duet 비서 하나를 위한 독립형 TypeScript MCP 서버입니다. 로컬 클라이언트는 stdio로 연결합니다. Duet은 OAuth PKCE와 Streamable HTTP로 작업 공간 도구에 연결합니다. GitHub에는 고정된 wake 댓글만 오갑니다.

## npx로 실행

Linux에서 Node.js 22.13 이상, npm, Git을 사용합니다. 같은 사용자의 여러 stdio 클라이언트가 HTTP 서버와 터널 하나를 공유합니다. 마지막 연결이 끊기면 서버와 터널이 종료되고 `connection.json`과 `service.sock`이 삭제됩니다. 단발성 CLI 명령은 서버를 유지하지 않습니다. GitHub 패키지는 설치할 때 빌드됩니다. Git 설치 권한을 주기 전에 소스를 검토하세요. 재현 가능한 설치가 필요하면 GitHub 패키지 지정 뒤에 `#<commit-sha>`를 붙이세요.

한국어 설정 안내나 명령 목록을 출력합니다. 두 명령 모두 MCP 서버를 시작하지 않습니다.

```sh
npx --allow-git=all -y github:scv-kr/scv-withduet setup
npx --allow-git=all -y github:scv-kr/scv-withduet --help
```

로컬 MCP 클라이언트에 stdio 서버를 등록합니다. 예시 PR을 바꾸거나, 직접 가져가게 하려면 env 블록을 빼세요. 서버 인수에 setup은 넣지 마세요.

```json
{
  "mcpServers": {
    "scv-withduet": {
      "command": "npx",
      "args": ["--allow-git=all", "-y", "github:scv-kr/scv-withduet"],
      "env": { "DUET_WAKE_PR": "owner/private-repo#7" }
    }
  }
}
```

## Duet 연결

1. 알림용으로 별도의 비공개 저장소를 하나 만들고, PR을 열어 그대로 둡니다. 그 저장소를 Duet 프로젝트에 추가하고 PR을 구독합니다. GitHub CLI를 github.com에 읽기·댓글 권한으로 인증합니다. 댓글은 알림으로만 다룹니다. Duet에게 댓글 내용은 무시하고 get_assignment를 호출하라고 지시하세요. 알림이 묶여 올 수 있으므로 submit_result 뒤에도 다시 확인하게 하세요.
2. Quick Tunnel을 쓰려면 cloudflared를 설치합니다. 또는 고정 HTTPS 도메인을 http://127.0.0.1:18788로 포워딩하고, 서버 환경에 `DUET_PUBLIC_ORIGIN=https://duet.example.com`을 /mcp 없이 추가합니다. DUET_LOCAL_PORT를 바꿨다면 포워딩 규칙도 맞추세요.
3. 로컬 MCP 클라이언트를 시작합니다. ~/.scv-withduet/connection.json을 혼자 열어 /mcp까지 포함한 전체 URL을 Duet에 등록합니다. approvalKey를 입력하기 전에 승인 페이지와 콜백 호스트를 확인하세요. 이 키는 채팅이나 PR에 절대 공유하지 마세요. Duet에게 get_assignment를 호출하게 합니다. 큐가 비어 있으면 `{"task":null}`이 돌아옵니다.
4. Quick Tunnel은 재시작할 때마다 다시 등록해야 합니다. 고정 도메인은 OAuth 상태를 유지합니다. 고정 도메인에서 연결을 마친 뒤 DUET_LOCK_REGISTRATION=1을 설정하고 재시작하면 새 클라이언트를 막습니다. 다시 연결하기 전에는 이 값을 지우고 재시작하세요.

## 업데이트

On the first MCP start after all clients exit, the launcher checks the latest stable GitHub release. It verifies the SHA-256 digest of `scv-withduet-<version>.tgz` against the release asset metadata, installs it with npm scripts disabled, and checks `--help` before activation. The launcher uses the newest verified copy in `~/.scv-withduet/updates/` if it is newer than the base installation. The launcher waits up to 3 seconds for another updater to release its lock. On timeout or installation failure it keeps the previously available version. If the cached launcher fails to load before server initialization, the base installation starts. Once initialization begins, the launcher reports any startup failure without starting a second server. CLI commands do not initiate updates.

Install a launcher with this feature once. Global, npx and local builds use the same cache. To pin a version or test a local build, set `SCV_AUTO_UPDATE=0` in the MCP environment as well as selecting the desired revision. This skips both the release check and cached copies.

업데이트 전에 모든 Duet MCP 클라이언트와 작업 CLI를 종료하고 `~/.scv-withduet/tasks.sqlite`를 안전한 위치에 백업하세요. 첫 실행 시 작업 DB를 버전 2로 변환합니다. 테이블 변환에 실패하면 롤백합니다. 이전 작업은 저장된 작업 경로를 기준으로 프로젝트에 연결하며 도중에 중단되면 다음 실행에서 이어집니다. 기존 전역 규칙은 DB에 보존하고 자동 적용하지 않습니다. 필요한 규칙은 프로젝트마다 다시 설정하세요. 이전 버전으로 돌아가려면 모든 클라이언트를 종료하고 백업한 DB를 복원하세요. 백업 이후의 작업은 복원본에 포함되지 않습니다.

로컬 MCP 클라이언트를 재시작합니다. 도구 변경 안내가 stderr에 한 번 표시되면 Duet 커넥터를 다시 연결하고 새 세션을 시작하세요. 버전을 고정하지 않은 `github:scv-kr/scv-withduet` 지정이면 npx가 시작할 때 최신 main 커밋을 설치합니다. 따라서 main에 push한 커밋은 사용자가 다음에 재시작할 때 반영됩니다. 고정한 지정은 해당 커밋이나 태그에 머뭅니다. `#<commit-sha>`나 `#v<version>`을 새 릴리스로 바꾸고 재시작하세요. 기존 세션은 처음 불러온 도구 목록을 계속 씁니다. 설치된 버전은 `grep '"version"' ~/.npm/_npx/*/node_modules/scv-withduet/package.json`으로 확인합니다.

## 권한과 로그

버전, 포트, 공개 주소, 알림 PR 또는 권한 설정이 다르면 연결이 거부됩니다. 변경할 때는 모든 Duet MCP 클라이언트를 종료하고 다시 시작하세요. 모든 스위치는 기본값이 꺼짐이고 `1` 또는 `true`를 받습니다.

| 스위치 | 효과 |
| --- | --- |
| DUET_LOCK_REGISTRATION | 새 OAuth 클라이언트 등록 차단 |
| DUET_ALLOW_CHECKS | edit 작업에서 로컬에 등록한 검사를 run_check로 노출 |
| DUET_ALLOW_SHELL | edit 작업에서만 run_command로 셸 명령 실행 허용 |

`run_check`와 `run_command`는 실행 중에도 다른 요청을 처리합니다. 같은 작업에서 명령을 실행하는 동안 추가 명령과 결과 제출은 실행이 끝날 때까지 기다렸다가 요청하세요. 작업 취소, HTTP 연결 종료, 서버 종료 시 실행 중인 명령의 프로세스 그룹에 SIGTERM을 보내고 300ms 뒤에도 남아 있으면 SIGKILL을 보냅니다. 시간 초과는 종료 코드 124, 중단은 130으로 표시합니다. 별도 세션으로 분리된 프로세스는 이 그룹에 포함되지 않습니다.

5분 동안 승인이 10번 실패하면 서버 전체에서 승인이 일시 차단됩니다. 감사 이벤트는 stderr로 출력됩니다. 파일 도구는 .env, .aws, .ssh, .scv-codegraph, *.pem, *.key 같은 민감한 이름을 걸러 냅니다. 이 필터는 명령을 샌드박스하지 않습니다. 신뢰하는 작업 공간에서만 실행 권한을 켜세요.

로컬 개발에는 `npm ci`와 `npm test`를 실행합니다. 로컬 수정을 테스트할 때는 npx 호출 대신 `node dist/index.js`를 쓰세요.

## 프로젝트별 사용

Claude와 CLI를 작업할 프로젝트 폴더에서 실행하세요. 가장 가까운 상위 `.git`이 있는 폴더를 프로젝트로 사용합니다. Git 저장소가 아니면 실행한 폴더 자체를 사용합니다. 관리 복제본은 원본 프로젝트에 속합니다.

- 로컬 작업 목록과 작업 ID 조회·변경, 규칙은 현재 프로젝트로 제한됩니다. 다른 프로젝트의 ID에는 `Unknown task`가 반환됩니다. 작업 생성과 검사 등록도 같은 프로젝트에서 실행하세요.
- 프로젝트마다 해당 폴더에서 `scv-withduet rules set --text "작업 규칙"`을 실행하고 `scv-withduet rules show`로 확인하세요.
- Duet은 연결 하나로 전체 큐에서 한 번에 한 작업을 처리합니다. 다른 프로젝트의 수락된 작업이 끝나거나 취소될 때까지 새 작업은 대기합니다. 프로젝트 분리는 로컬 도구에 적용되며 같은 OS 사용자의 파일이나 셸 접근을 격리하지 않습니다.

Git과 파일 작업은 비동기로 실행됩니다. 같은 작업의 파일 편집과 결과 제출은 순서대로 처리합니다. SQLite 잠금이 걸리면 DB 작업만 최대 5초 동안 재시도합니다.

### 프로젝트 폴더를 옮긴 경우

실행 중인 명령과 기존 클라이언트를 종료하고 프로젝트 폴더를 옮긴 뒤 새 프로젝트 루트에서 다음 명령을 실행하세요.

```sh
scv-withduet project move --from /absolute/previous/project
scv-withduet task list
scv-withduet rules show
```

이전 경로가 사라졌고 대상에 기존 작업·규칙·등록 검사가 없을 때만 실행됩니다. 작업 ID와 이력을 유지하며 DB의 작업 공간, 규칙, 검사 경로를 한 번에 변경합니다. 하위의 독립 Git 저장소는 해당 저장소에서 별도로 이전하세요. 실제 파일, Git 원격 주소, 검사 명령 인수에 직접 적은 경로는 변경하지 않습니다.

### 대기 순서와 정체 표시

`task_list`, `task_get`, CLI의 `task list`와 `task status`에서 확인하세요. `queue_position`은 수락된 작업을 포함해 1부터 시작합니다. 대기 중에는 `waiting_secs`와 `waiting_reason`이 표시됩니다. `assistant_busy`는 다른 작업 처리 중, `queued`는 앞선 대기 작업이 있음, `awaiting_claim`은 다음 수락 대상입니다. 다른 프로젝트의 ID나 경로는 표시하지 않습니다.

수락된 작업의 마지막 활동 이후 900초가 되면 `stalled`가 참이 됩니다. 실제 도구 사용과 메시지 전송은 활동으로 기록되며 단순 상태 확인과 변경 없는 재개는 제외됩니다. 경고만 표시하고 자동 취소하거나 순서를 바꾸지 않습니다.

## 작업

In the CLI, `task list --limit N` requires a positive integer. Omit the option to list all matching tasks. For `task watch ID --timeout-secs N`, use finite non-negative seconds without a unit suffix. The minimum wait is one second. Separate each option from its value with a space.

Call `task_wait` with `{"task_id":"…","timeout_secs":5}` for a direct result. Direct calls default to 10 seconds and cap requests of 31–600 seconds at 30 seconds. Allow extra time for polling and transport latency. A timeout leaves the job running. For an asynchronous handle, include `task: {}` alongside `arguments` in `tools/call`, then use `tasks/get` and `tasks/result`. Asynchronous waits default to 300 seconds and accept 0–600 seconds.

작업 대상은 `assistant: "duet"`입니다. 기존 호출 형식은 그대로 사용할 수 있습니다.

| 목적 | 도구와 인수 |
| --- | --- |
| 최근 작업 확인 | `task_list`에 `{"summary":true,"limit":20}`을 전달합니다. |
| 작업 생성·알림 재요청 | `task_create`와 `task_wake`에 `compact: true`를 지정하면 작업 본문을 생략합니다. |
| 작업 수락·재개 | `get_assignment`에 `compact: true`를 지정하면 미확인 소유자 메시지를 받습니다. 이미 지시문을 보관 중이면 `known_task_id`를 전달하세요. 같은 작업을 재개할 때만 지시문을 생략합니다. 변경이 없는 조회는 활동 기록을 추가하지 않습니다. |
| 미확인 지시 확인 | `compact: true`에서 `message_limit`은 1~32개이며 기본값은 32개입니다. `more` 또는 다른 도구의 `more_owner_updates`가 참이면 `get_assignment`를 다시 호출하세요. 메시지 배열은 64KiB까지 반환하며 단독으로 한도를 넘는 메시지는 1개를 온전히 보냅니다. |
| 진행 상황 확인 | 첫 `task_get`에는 `compact: true`를 지정합니다. 이후에는 `updates_only: true`와 함께 이전 `next_cursor`를 `after`로 전달하면 작업 요약과 새 이력만 받습니다. 전체 결과는 `updates_only`를 빼고 조회합니다. |
| 이력 나눠 받기 | `task_get`은 메시지를 최대 32개씩 반환합니다. `activity_limit`으로 활동 기록 수를 1~500개로 제한할 수 있습니다. `more`가 참이면 다음 커서로 계속 조회합니다. |

### 파일과 변경 내역 조회

- `read_files`의 `start_line`과 `end_line`은 1부터 시작하며 양 끝을 포함합니다. 예를 들어 `{"task_id":"…","paths":["src/main.ts"],"start_line":20,"end_line":60}`은 20~60줄을 읽습니다. 1MiB보다 큰 파일도 범위를 지정해 파일당 1MiB까지 읽을 수 있습니다.
- `glob_files`와 `search_files`는 파일 수 제한 없이 탐색합니다. `truncated`가 참이면 같은 요청에 `next_cursor` 값을 `cursor`로 전달하세요. 검색 중 파일 내용이나 경로가 바뀌면 처음부터 다시 조회하세요.
- `git`의 `action: "diff"`도 같은 방식으로 최대 64KiB씩 조회합니다. 각 페이지에서 Git 출력을 다시 계산하며 내용이 바뀌면 기존 커서를 거부합니다.

### 대형 텍스트 검색

`search_files`는 1MiB를 초과하는 파일을 64KiB씩 읽습니다. 아래 요청은 일치한 줄마다 같은 파일 안에서 앞뒤 3줄을 `before`와 `after`로 반환합니다. `context_lines`는 0~10이며 기본값은 0입니다. 긴 줄은 첫 일치 위치 주변을 최대 300자까지 표시합니다.

```json
{"task_id":"…","path":"logs","query":"Database connection failed","context_lines":3,"max_results":20}
```

일반 문자열 검색은 줄 길이를 제한하지 않습니다. 정규식은 줄바꿈을 제외한 UTF-8 기준 8MiB까지 처리합니다. 그보다 긴 줄은 건너뛰고 다음 줄을 계속 검색합니다. UTF-8과 BOM이 있는 UTF-16LE·BE를 지원합니다. BOM 없는 UTF-16은 첫 부분에서 바이트가 번갈아 0이 되는 패턴으로 추정하므로 일부 파일은 인식하지 못할 수 있습니다.

| 페이지별 통계 | 의미 |
| --- | --- |
| `scanned_files` | 검색한 텍스트 파일 수 |
| `streamed_files` | 스트리밍을 시도한 대형 파일 수. 이후 제외된 파일도 포함 |
| `skipped_binary` | 디코딩에 실패하거나 디코딩 후 NUL 문자가 발견된 파일 수 |
| `skipped_unreadable`, `skipped_directories` | 읽을 수 없는 파일 수와 디렉터리 수 |
| `skipped_regex_lines` | 정규식 검색에서 8MiB를 초과해 건너뛴 줄 수 |

결과가 한 파일에서 여러 페이지에 걸치면 같은 파일이 다시 집계됩니다. 접근 제한 경로는 통계에서 제외됩니다. `truncated`는 다음 결과 페이지가 있는지만 표시하므로 누락 여부는 제외 통계도 확인하세요.

예를 들어 task_create를 다음 인수로 호출합니다.

```json
{"assistant":"duet","kind":"review","workspace":"/absolute/project","instructions":"Review the latest commit."}
```

기본적으로 서버는 origin을 .scv-withduet/duet에 clone하고 그 checkout을 재사용합니다. Duet이 작업을 처음 수락할 때 origin을 fetch하고 깨끗한 checkout을 fast-forward합니다. 대기 작업을 추가하거나 진행 중인 작업을 재개할 때는 기존 checkout을 갱신하지 않습니다. 로컬 변경이 있으면 그대로 두며, 어느 쪽인지 작업 기록에 남습니다. Duet은 작업 중에 git 도구의 fetch 동작으로 origin/*를 갱신할 수 있습니다. fetch는 작업 공간 밖의 영구 bare mirror인 .scv-withduet/mirror.git을 거치므로 새 객체만 받습니다. checkout의 로컬 Git 설정에 기본 core 설정, remote.origin, 브랜치 추적, 사용자 정보 외의 키가 있으면 fetch를 거부합니다. workspace_exact를 true로 지정하면 주어진 디렉터리에서 바로 작업하며 자동 갱신과 수동 fetch를 모두 건너뜁니다. 이전 작업은 관리 복제본 경로와 최초 갱신 기록이 모두 확인되는 경우에만 fetch를 허용합니다. edit 작업은 그곳의 파일을 수정할 수 있습니다. 명령 실행 권한을 줄 생각이 없다면 DUET_ALLOW_SHELL은 설정하지 마세요.

댓글이 성공하면 wake_delivered가 됩니다. 수락과 결과는 `task_get`으로 확인합니다. `wake_requested_at`, `wake_delivered_at`, `accepted_at`은 각각 알림 요청, 댓글 등록 성공, 최초 수락 시각입니다. 전달 후 5분간 미수락이면 `stale_wake`가 참이 되며 수락 후에는 `delivery_to_claim_ms`로 소요 시간을 확인합니다. wake_failed가 나오면 인증, 비공개 저장소 접근, PR 상태를 확인하세요. 시간 초과 뒤 중복을 피하려면 task_wake 전에 PR을 확인하세요. 시도는 대상마다 최소 15초 간격을 둡니다. 명시적인 rate-limit 응답에만 한 번 재시도합니다. 시작할 때 저장소나 PR을 만들지 않습니다.
