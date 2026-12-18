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

업데이트 전에 모든 Duet MCP 클라이언트와 작업 CLI를 종료하고 `~/.scv-withduet/tasks.sqlite`를 안전한 위치에 백업하세요. 새 버전에서 처음 작업 DB를 열면 메시지와 활동 이력을 별도 테이블로 옮깁니다. 변환에 실패하면 변경 사항을 롤백합니다. 이전 버전으로 돌아가려면 모든 클라이언트를 종료하고 백업한 DB를 복원하세요. 백업 이후의 작업은 복원본에 포함되지 않습니다.

로컬 MCP 클라이언트를 재시작합니다. 도구 변경 안내가 stderr에 한 번 표시되면 Duet 커넥터를 다시 연결하고 새 세션을 시작하세요. 버전을 고정하지 않은 `github:scv-kr/scv-withduet` 지정이면 npx가 시작할 때 최신 main 커밋을 설치합니다. 따라서 main에 push한 커밋은 사용자가 다음에 재시작할 때 반영됩니다. 고정한 지정은 해당 커밋이나 태그에 머뭅니다. `#<commit-sha>`나 `#v<version>`을 새 릴리스로 바꾸고 재시작하세요. 기존 세션은 처음 불러온 도구 목록을 계속 씁니다. 설치된 버전은 `grep '"version"' ~/.npm/_npx/*/node_modules/scv-withduet/package.json`으로 확인합니다.

## 권한과 로그

버전, 포트, 공개 주소, 알림 PR 또는 권한 설정이 다르면 연결이 거부됩니다. 변경할 때는 모든 Duet MCP 클라이언트를 종료하고 다시 시작하세요. 모든 스위치는 기본값이 꺼짐이고 `1` 또는 `true`를 받습니다.

| 스위치 | 효과 |
| --- | --- |
| DUET_LOCK_REGISTRATION | 새 OAuth 클라이언트 등록 차단 |
| DUET_ALLOW_CHECKS | edit 작업에서 로컬에 등록한 검사를 run_check로 노출 |
| DUET_ALLOW_SHELL | 원격 명령 실행용 run_command 노출 |

5분 동안 승인이 10번 실패하면 서버 전체에서 승인이 일시 차단됩니다. 감사 이벤트는 stderr로 출력됩니다. 파일 도구는 .env, .aws, .ssh, .scv-codegraph, *.pem, *.key 같은 민감한 이름을 걸러 냅니다. 이 필터는 명령을 샌드박스하지 않습니다. 신뢰하는 작업 공간에서만 실행 권한을 켜세요.

로컬 개발에는 `npm ci`와 `npm test`를 실행합니다. 로컬 수정을 테스트할 때는 npx 호출 대신 `node dist/index.js`를 쓰세요.

## 작업

작업 대상은 `assistant: "duet"`입니다. 기존 호출 형식은 그대로 사용할 수 있습니다.

| 목적 | 도구와 인수 |
| --- | --- |
| 최근 작업 확인 | `task_list`에 `{"summary":true,"limit":20}`을 전달합니다. |
| 작업 생성·알림 재요청 | `task_create`와 `task_wake`에 `compact: true`를 지정하면 작업 본문을 생략합니다. |
| 작업 수락·재개 | `get_assignment`에 `compact: true`를 지정하면 지시문과 읽지 않은 소유자 메시지를 받고 활동 이력을 생략합니다. |
| 진행 상황 확인 | 첫 `task_get`에는 `compact: true`를 지정합니다. 이후에는 `updates_only: true`와 함께 이전 `next_cursor`를 `after`로 전달하면 작업 요약과 새 이력만 받습니다. 전체 결과는 `updates_only`를 빼고 조회합니다. |
| 이력 나눠 받기 | `task_get`은 메시지를 최대 32개씩 반환합니다. `activity_limit`으로 활동 기록 수를 1~500개로 제한할 수 있습니다. `more`가 참이면 다음 커서로 계속 조회합니다. |

예를 들어 task_create를 다음 인수로 호출합니다.

```json
{"assistant":"duet","kind":"review","workspace":"/absolute/project","instructions":"Review the latest commit."}
```

기본적으로 서버는 origin을 .scv-withduet/duet에 clone하고 그 checkout을 재사용합니다. 새 작업마다 origin을 fetch하고 깨끗한 checkout을 fast-forward합니다. 로컬 변경이 있으면 그대로 두며, 어느 쪽인지 작업 기록에 남습니다. Duet은 작업 중에 git 도구의 fetch 동작으로 origin/*를 갱신할 수 있습니다. fetch는 작업 공간 밖의 영구 bare mirror인 .scv-withduet/mirror.git을 거치므로 새 객체만 받습니다. checkout의 로컬 Git 설정에 기본 core 설정, remote.origin, 브랜치 추적, 사용자 정보 외의 키가 있으면 fetch를 거부합니다. workspace_exact를 true로 지정하면 주어진 디렉터리에서 바로 작업하며 자동 갱신과 수동 fetch를 모두 건너뜁니다. 이전 작업은 관리 복제본 경로와 최초 갱신 기록이 모두 확인되는 경우에만 fetch를 허용합니다. edit 작업은 그곳의 파일을 수정할 수 있습니다. 명령 실행 권한을 줄 생각이 없다면 DUET_ALLOW_SHELL은 설정하지 마세요.

댓글이 성공하면 wake_delivered가 됩니다. 수락과 결과는 `task_get`으로 확인합니다. `wake_requested_at`, `wake_delivered_at`, `accepted_at`은 각각 알림 요청, 댓글 등록 성공, 최초 수락 시각입니다. 전달 후 5분간 미수락이면 `stale_wake`가 참이 되며 수락 후에는 `delivery_to_claim_ms`로 소요 시간을 확인합니다. wake_failed가 나오면 인증, 비공개 저장소 접근, PR 상태를 확인하세요. 시간 초과 뒤 중복을 피하려면 task_wake 전에 PR을 확인하세요. 시도는 대상마다 최소 15초 간격을 둡니다. 명시적인 rate-limit 응답에만 한 번 재시도합니다. 시작할 때 저장소나 PR을 만들지 않습니다.
