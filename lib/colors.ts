/**
 * 팀 색상 팔레트.
 *
 * DB 에는 hex 가 아니라 키만 저장한다 (005 마이그레이션의 teams_color_valid 제약).
 * 자유 hex 를 받으면 다크 모드에서 글자가 묻히는 조합을 막을 수 없다.
 * 키로 두면 라이트/다크 각각에 검증된 클래스를 여기서 한 번만 정해두면 된다.
 *
 * 팔레트를 늘릴 때는 005 의 check 제약과 이 파일을 함께 고친다.
 */
export const TEAM_COLORS = [
  "indigo",
  "rose",
  "amber",
  "emerald",
  "sky",
  "violet",
  "orange",
  "teal",
] as const;

export type TeamColor = (typeof TEAM_COLORS)[number];

export const DEFAULT_COLOR: TeamColor = "indigo";

/** 한국어 이름. 색 고르기 UI 의 aria-label 에 쓴다. */
export const COLOR_LABELS: Record<TeamColor, string> = {
  indigo: "남보라",
  rose: "분홍",
  amber: "노랑",
  emerald: "초록",
  sky: "하늘",
  violet: "보라",
  orange: "주황",
  teal: "청록",
};

/**
 * 시간표 블록에 쓰는 클래스.
 * Tailwind 는 문자열 조합으로 만든 클래스명을 스캔하지 못하므로
 * (`bg-${color}-100` 같은 건 빌드에서 사라진다) 전부 리터럴로 적는다.
 */
const BLOCK: Record<TeamColor, string> = {
  indigo:
    "bg-indigo-100 text-indigo-900 hover:bg-indigo-200 dark:bg-indigo-950 dark:text-indigo-100 dark:hover:bg-indigo-900",
  rose:
    "bg-rose-100 text-rose-900 hover:bg-rose-200 dark:bg-rose-950 dark:text-rose-100 dark:hover:bg-rose-900",
  amber:
    "bg-amber-100 text-amber-900 hover:bg-amber-200 dark:bg-amber-950 dark:text-amber-100 dark:hover:bg-amber-900",
  emerald:
    "bg-emerald-100 text-emerald-900 hover:bg-emerald-200 dark:bg-emerald-950 dark:text-emerald-100 dark:hover:bg-emerald-900",
  sky:
    "bg-sky-100 text-sky-900 hover:bg-sky-200 dark:bg-sky-950 dark:text-sky-100 dark:hover:bg-sky-900",
  violet:
    "bg-violet-100 text-violet-900 hover:bg-violet-200 dark:bg-violet-950 dark:text-violet-100 dark:hover:bg-violet-900",
  orange:
    "bg-orange-100 text-orange-900 hover:bg-orange-200 dark:bg-orange-950 dark:text-orange-100 dark:hover:bg-orange-900",
  teal:
    "bg-teal-100 text-teal-900 hover:bg-teal-200 dark:bg-teal-950 dark:text-teal-100 dark:hover:bg-teal-900",
};

/** 색 고르기 버튼의 견본 클래스. 블록과 같은 계열이되 채도를 올려 알아보기 쉽게. */
const SWATCH: Record<TeamColor, string> = {
  indigo: "bg-indigo-400",
  rose: "bg-rose-400",
  amber: "bg-amber-400",
  emerald: "bg-emerald-400",
  sky: "bg-sky-400",
  violet: "bg-violet-400",
  orange: "bg-orange-400",
  teal: "bg-teal-400",
};

/** 팔레트에 없는 값(구버전 데이터, 손으로 넣은 값)은 기본색으로 되돌린다. */
export function normalizeColor(color: string | null | undefined): TeamColor {
  return color && (TEAM_COLORS as readonly string[]).includes(color)
    ? (color as TeamColor)
    : DEFAULT_COLOR;
}

export function blockClass(color: string | null | undefined): string {
  return BLOCK[normalizeColor(color)];
}

export function swatchClass(color: string | null | undefined): string {
  return SWATCH[normalizeColor(color)];
}
