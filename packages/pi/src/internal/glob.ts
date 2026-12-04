/**
 * Shell that sets `p` to the path in `$1`, with a leading `~` as the home
 * directory: a path given as an argument is not expanded by a shell.
 */
export const HOME_PATH = 'p=$1; case $p in "~") p=$HOME ;; "~/"*) p=$HOME/${p#"~/"} ;; esac';

/**
 * The glob command for a guest whose `uname -s` is `os`. macOS ships bash
 * 3.2, which has no `globstar`, so a Darwin guest globs in zsh, which
 * expands `**` itself. Both keep a pattern with spaces whole while it still
 * expands: bash with an empty IFS, zsh with `${~2}`.
 */
export const globCommand = (os: string, path: string, pattern: string): ReadonlyArray<string> =>
  os === "Darwin"
    ? [
        "zsh",
        "-o",
        "nullglob",
        "-c",
        `${HOME_PATH}; cd "$p" && printf "%s\\n" \${~2}`,
        "glob",
        path,
        pattern,
      ]
    : [
        "bash",
        "-O",
        "globstar",
        "-O",
        "nullglob",
        "-c",
        `${HOME_PATH}; cd "$p" && IFS= && printf "%s\\n" $2`,
        "glob",
        path,
        pattern,
      ];
