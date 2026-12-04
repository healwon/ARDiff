# 평가 task: 리팩터링에서 생긴 회귀 고치기

각 폴더의 `newV`는 `oldV`를 **리팩터링하다가 실수로 동작이 바뀐 버전**입니다. 참가자의 목표는 **모든 입력에서 old와 같은 결과를 내도록 `newV`를 고치는 것**이고, old를 그대로 복사해 넣으면 안 됩니다. 참가자에게는 old가 무엇을 하는 코드인지 설명하지 않습니다(`task.json`의 설명, 코드의 주석 모두 없음).

`task.json`의 `inputs`(예: LeapYear의 `{"year": [1, 3000]}`)를 주면 그 매개변수는 테스트 입력, 시각화의 입력, ARDiff-lite의 범위가 모두 그 안으로 제한됩니다. 없으면 ARDiff처럼 -100..100입니다.

`task.json`의 `bound`는 ARDiff의 `--b`와 같습니다. ARDiff-lite가 경로 하나에서 따라가는 입력에 따른 분기의 최대 수이고, 기본값은 ARDiff처럼 5입니다. 이보다 깊은 경로는 검사하지 않습니다. GradePoint는 기존 버전의 if-else가 6단계라서 `"bound": 6`입니다.

| task | 리팩터링 (의도) | 생긴 회귀 | 참고 수정 (`fixedV`) |
|---|---|---|---|
| `Tutorial1` (T1, 시각화) | a에서 시작해 b가 더 크면 바꾸기 | 바꿀 때 `r = a`를 다시 넣음 | `r = b` |
| `Tutorial2` (T2, line diff만) | 더 작은 값을 `smaller` 변수에 담기 | 비교가 뒤집힘 `b > smaller` | `<` |
| `ParkingFee` | 올림 식을 다시 쓰고, 상한을 `Math.min`으로 바꿔 회원 할인 뒤로 옮김 | 올림을 `(minutes - 30) / 10 + 1`로 씀(10분 단위로 딱 떨어지면 한 단위 더 냄), 상한을 회원 할인 뒤에 적용(오래 주차한 회원이 더 냄) | `(minutes - 30 + 9) / 10`, 상한을 회원 할인 앞으로 |
| `GradePoint` | if 사슬을 10점마다 1학점씩 계산하는 식으로 바꿈 | `(score - 60) / 10 + 1`: int 나눗셈이 0 쪽으로 버려서 51~59가 1이 됨, `score >= 100`을 범위 밖으로 봄(100이 -1) | `(score - 50) / 10`, `score > 100` |
| `OvertimeRate` | 일반·초과 시간을 `Math.min` / `Math.max`로 나눔 | 1.5배를 한 번에 내림(old는 시간마다) | `over * (rate * 3 / 2)` |
| `Shipping` | 배송비를 이름 붙인 부분으로 조립 | `total > 100`(100은 무료가 아니게 됨) | `>=` |
| `AgeDiscount` | 조건에 이름을 붙여 할인 규칙 하나로 합침 | `senior = age > 65`(65세가 빠짐) | `>=` |
| `LeapYear` | 중첩 if를 조건 하나로 합침 | `(year % 4 == 0 \|\| year % 400 == 0) && year % 100 != 0`: 400의 배수(2000 등)가 윤년이 아니게 됨 | `year % 4 == 0 && year % 100 != 0 \|\| year % 400 == 0` |

**난이도(`task.json`의 `difficulty`):** 하 `Shipping`, `AgeDiscount` · 중 `OvertimeRate`, `LeapYear` · 상 `ParkingFee`, `GradePoint`. 시각화 배정은 난이도마다 둘 중 하나를 무작위로 시각화, 다른 하나를 line diff로 해서 3:3으로 맞춥니다. 난이도는 참가자에게 보이지 않고 결과(이슈 표, JSON)에만 기록됩니다.

검증 (old와 비교, 넓은 범위 전수 실행 / ARDiff-lite):

| task | new (주어진 것) | fixed |
|---|---|---|
| `Tutorial1` | 28920/58081 다름 · NOT EQUIVALENT | 0 다름 · EQUIVALENT |
| `Tutorial2` | 57840/58081 다름 · NOT EQUIVALENT | 0 다름 · EQUIVALENT |
| `ParkingFee` | 1847/8204 다름 · NOT EQUIVALENT | 0 다름 · EQUIVALENT |
| `GradePoint` | 10/701 다름 · NOT EQUIVALENT | 0 다름 · EQUIVALENT |
| `OvertimeRate` | 2340/11193 다름 · NOT EQUIVALENT | 0 다름 · EQUIVALENT |
| `Shipping` | 243/41553 다름 · NOT EQUIVALENT | 0 다름 · EQUIVALENT |
| `AgeDiscount` | 90/13741 다름 · NOT EQUIVALENT | 0 다름 · EQUIVALENT |
| `LeapYear` | 13/5001 다름 · NOT EQUIVALENT | 0 다름 · EQUIVALENT |

## 과제 페이지 (`eval.html`)

사이트의 `eval.html`에서 과제를 바로 풀 수 있습니다. old는 고정(읽기 전용)이고 new를 고치면 체크리스트가 실시간으로 바뀝니다.

- **흐름:** 시작 페이지 → 과제 전 설문 → 튜토리얼 T1(시각화), T2(line diff만) → 과제 1~6 → finish → 과제 후 설문 → 결과(이슈 제출 / JSON 다운로드)
- **판정 표시:** 두 화면 모두 ARDiff-lite의 판정(EQUIVALENT / NOT EQUIVALENT / UNKNOWN)만 보여 줍니다. 정제 단계와 z3 로그는 과제 페이지에서 보이지 않습니다. 테스트 입력(old와 new의 상수로 만든 입력)에서 old와 같은 결과이고 ARDiff-lite가 EQUIVALENT라고 하면(판정하지 못하면 테스트만으로) `solved`가 됩니다. 테스트 결과 줄은 ARDiff-lite가 판정하지 못했거나 쓸 수 없을 때만 나옵니다.
- 과제 **순서**와 **화면**(과제 1~6 중 난이도별로 하나씩, 3개는 시각화, 3개는 line diff만)은 브라우저마다 무작위로 정해지고 유지됩니다. 튜토리얼은 항상 맨 앞이고 각자 `task.json`의 `"view"`를 따릅니다.
- **시각화 화면:** 에디터의 line diff는 시각화 없는 화면과 같고, 여기에 예시 입력 표와 선택한 입력의 실행 흐름(나란히 보기 코드, 화살표)이 더해집니다. 두 실행이 갈라지는 지점은 따로 표시하지 않습니다. 변경을 결과에 주는 영향별로 색칠하는 표시는 과제 페이지에서 쓰지 않습니다(playground에는 있음). 입력을 선택하면 반환값에 영향을 주지 않는 줄은 항상 흐리게 나옵니다(켜고 끄는 버튼은 과제 페이지에 없음).
- **시각화 없는 화면:** 에디터에 표시한 line diff(old의 삭제·변경 줄은 빨강, new의 추가·변경 줄은 초록)와 ARDiff-lite의 판정만 보입니다. 입력 목록, 실행 흐름, 나란히 보기 코드는 나오지 않습니다.
- 고친 코드는 과제별로 브라우저에 저장되고, `reset`으로 처음 new로 돌아갑니다.
- 헤더의 **restart**: 새 참가자용. 한 번 더 눌러 확인하면 순서·배정을 새로 뽑고 저장된 수정·측정·설문을 모두 지운 뒤 시작 페이지로 돌아갑니다.
- **측정:** 과제마다 화면, 활동 시간(그 과제가 화면에 있고 탭이 보이는 동안), 처음 solved가 된 활동 시간, 수정 횟수, 마지막 solved 여부, 마지막 코드. **finish** 후 결과 표에서 **Submit as a GitHub issue**(이 저장소에 `[eval] results <참가자 ID> <시각>` 제목의 **공개** 이슈가 미리 채워진 채 열림; 링크가 길면 코드는 클립보드로 복사해 붙여 넣음) 또는 **download JSON**.
- **시간 제한:** 튜토리얼이 아닌 과제는 활동 시간 5분이 지나면 끝납니다(참가자에게 남은 시간은 보이지 않음). 코드가 잠기고 "제한시간이 종료되었습니다." 화면이 뜨며, 버튼을 누르면 다음 과제로(마지막 과제면 결과로) 넘어갑니다. 5분 안에 solved가 된 과제는 끊지 않습니다. 결과에는 `timedOut`(표에서는 "no (time up)")으로 남습니다.
- **넘어가기:** 과제는 해결되거나 제한시간이 끝나야 다음 과제로 넘어갈 수 있습니다(다음 버튼과 과제 목록의 뒤쪽 과제가 그때까지 비활성). 튜토리얼은 제한 없이 넘어갈 수 있고, 이전 과제로는 언제든 돌아갈 수 있습니다. **finish**는 모든 과제가 해결되거나 시간이 끝난 뒤에 눌립니다. 페이지를 시험해 볼 때는 `eval.html?nav=free`로 이 제한을 끌 수 있습니다.
- **설문**(`survey.json`): 질문 형식은 `choice`(`options` / `options_ko`), `multi`(복수 선택, `exclusive`는 혼자만 선택되는 보기), `scale`(1–5, `low` / `high`), `text`, `number`. `num`은 화면에 보이는 문항 번호입니다. 답은 이슈와 JSON(`survey.pre`, `survey.post`)에 들어갑니다. 서술형(`text`)이 아닌 문항은 답해야 넘어갈 수 있습니다.
- **언어:** 헤더의 **EN / 한국어**(또는 `?lang=ko` / `?lang=en`). 과제 설명은 `task.json`의 `title_ko`, `goal_ko`. 코드와 raw output은 번역하지 않고, 이슈와 JSON은 영어로 남기되 사용한 언어를 기록합니다.
- `eval.html?viz=1` / `?viz=0`은 과제 1~6를 모두 시각화 / line diff만으로 고정합니다. `eval.html#Shipping`처럼 과제를 바로 열 수 있습니다.
- 과제에 `specV.java`(old에 의도된 변경을 넣은 버전)를 두면 old 대신 그 spec이 기준이 되고, `task.json`의 `keep`에 제약 검사를 넣을 수 있습니다. 지금 과제들은 쓰지 않습니다.

## 참가자에게 주는 지시

> 리팩터링된 버전을 고쳐서 모든 입력에서 기존 버전과 똑같은 결과를 내게 하세요. 기존 버전을 그대로 복사해 넣지 마세요.

## 채점

1. **동작:** old와 같아야 합니다(테스트, ARDiff-lite).
2. **크기:** 참고 수정과 비교한 바뀐 토큰 수.
3. **시간:** 처음 solved가 된 활동 시간.
