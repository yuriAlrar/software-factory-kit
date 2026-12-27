// python プリセット（#33）のテストで使う道具: python・pytest・ruff・pyright を除いた PATH と、偽物の Python・ruff。
import fs from 'node:fs'
import path from 'node:path'

const HIDDEN = /^(python|python\d.*|pytest|ruff|pyright|pip\d*|uv)$/

/** 今の PATH から python・pytest・ruff・pyright などを除き、extraDirs を前に置いた PATH を作る（binDir にリンクを張る） */
export function pathWithoutPython(binDir, extraDirs = []) {
  fs.mkdirSync(binDir, { recursive: true })
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue
    let names
    try {
      names = fs.readdirSync(dir)
    }
    catch {
      continue
    }
    for (const name of names) {
      if (HIDDEN.test(name)) continue
      const link = path.join(binDir, name)
      if (fs.existsSync(link) || isLink(link)) continue
      try {
        fs.symlinkSync(path.join(dir, name), link)
      }
      catch {}
    }
  }
  return [...extraDirs, binDir].join(path.delimiter)
}

function isLink(p) {
  try {
    fs.lstatSync(p)
    return true
  }
  catch {
    return false
  }
}

/**
 * 偽物の Python を書く。hasPytest のとき `-c "import pytest"` が通り、`-m pytest ...` で「RAN <自分> <引数>」を出す。
 * hasRuff のとき `-c "import ruff"` が通り、`-m ruff ...` で「RUFF <引数>」を出す。
 */
export function writeFakePython(file, { hasPytest = false, hasRuff = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `#!/bin/sh
if [ "$1" = "-c" ]; then
  case "$2" in
    "import pytest") ${hasPytest ? 'exit 0' : 'exit 1'} ;;
    "import ruff") ${hasRuff ? 'exit 0' : 'exit 1'} ;;
  esac
  exit 1
fi
if [ "$1" = "-m" ] && [ "$2" = "pytest" ]; then
  shift 2
  echo "RAN $0 $*"
  exit 0
fi
if [ "$1" = "-m" ] && [ "$2" = "ruff" ]; then
  shift 2
  printf 'RUFF'; for a in "$@"; do printf ' [%s]' "$a"; done; echo
  exit 0
fi
exit 1
`, { mode: 0o755 })
}

/** 偽物の ruff を書く。引数を「RUFF [a] [b] ...」で出す。 */
export function writeFakeRuff(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `#!/bin/sh
printf 'RUFF'; for a in "$@"; do printf ' [%s]' "$a"; done; echo
`, { mode: 0o755 })
}
