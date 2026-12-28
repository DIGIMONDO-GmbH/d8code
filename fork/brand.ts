// oxlint-disable effecttsgo/global-console -- Release script run by plain Node in CI, with no Effect runtime.
// The apps built from this code. The repository a release runs in picks the brand, so D8 Code and
// the personal J4 Code fork share every file and merge without conflicts.
//
// Usage: GITHUB_REPOSITORY=<owner/repo> node fork/brand.ts <field>

const REPOSITORIES = {
  "DIGIMONDO-GmbH/d8code": {
    name: "D8 Code",
    short: "D8",
    slug: "D8-Code",
    // D8 Code used to be J4 Code. macOS, Android and SideStore update an installed app only when
    // the id and signing key stay the same, so these ids keep the old name.
    appId: "de.digimondo.j4code",
    scheme: "d8code",
    nitroScheme: "d8nitro",
    versionTag: "d8",
    // "d8" sorts before "j4", so one patch more makes D8 Code newer than any installed J4 Code.
    patchBump: "2",
    assets: "d8",
    background: "#1D4ED8",
    markPath:
      "M0 0H32L42 10V50L32 60H0Z M12 12V48H27L30 45V15L27 12Z M60 0H94L100 6V24L94 30L100 36V54L94 60H60L54 54V36L60 30L54 24V6Z M66 12V24H88V12Z M66 36V48H88V36Z",
  },
  "jappyjan/j4code": {
    name: "J4 Code",
    short: "J4",
    slug: "J4-Code",
    appId: "de.jappyjan.j4code",
    scheme: "j4code",
    nitroScheme: "j4nitro",
    versionTag: "j4",
    patchBump: "1",
    assets: "j4",
    background: "#0F766E",
    markPath: "M10 0H42V60H0V36H12V48H30V12H10Z M54 0H66V24H82V0H94V24H100V36H94V60H82V36H54Z",
  },
} as const;

type Repository = keyof typeof REPOSITORIES;
const isRepository = (value: string): value is Repository => Object.hasOwn(REPOSITORIES, value);

const repository = process.env.GITHUB_REPOSITORY ?? "";
if (!isRepository(repository)) {
  throw new Error(
    `brand: set GITHUB_REPOSITORY to one of ${Object.keys(REPOSITORIES).join(", ")} (got "${repository}")`,
  );
}

export const BRAND = { ...REPOSITORIES[repository], repository };

if (import.meta.main) {
  const value = Object.entries(BRAND).find(([field]) => field === process.argv[2])?.[1];
  if (value === undefined) throw new Error(`usage: brand.ts <${Object.keys(BRAND).join("|")}>`);
  console.log(value);
}
