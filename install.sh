#!/usr/bin/env bash
set -Eeuo pipefail

APP_NAME="Kuva"
DEFAULT_BRANCH="main"
DEFAULT_REPO="HorizonCode/Kuva"
DEFAULT_DIR="${HOME}/kuva"
INSTALLER_VERSION="20.17"

REPO_INPUT="${KUVA_REPO_URL:-${KUVA_REPO:-}}"
BRANCH="${KUVA_BRANCH:-$DEFAULT_BRANCH}"
INSTALL_DIR="${KUVA_DIR:-$DEFAULT_DIR}"
SOURCE_DIR="${KUVA_SOURCE_DIR:-}"
DIR_SET=0
REPO_SET=0
BRANCH_SET=0
ASSUME_YES=0
UPDATE=0
UNINSTALL=0
PURGE=0
TTY_FD=""

if [ -n "${KUVA_REPO_URL:-}" ] || [ -n "${KUVA_REPO:-}" ]; then REPO_SET=1; fi
if [ -n "${KUVA_BRANCH:-}" ]; then BRANCH_SET=1; fi
if [ -n "${KUVA_DIR:-}" ]; then DIR_SET=1; fi
case "${KUVA_UPDATE:-}" in
	1 | [Tt][Rr][Uu][Ee] | [Yy][Ee][Ss]) UPDATE=1 ;;
esac
case "${KUVA_UNINSTALL:-}" in
	1 | [Tt][Rr][Uu][Ee] | [Yy][Ee][Ss]) UNINSTALL=1 ;;
esac
case "${KUVA_PURGE:-}" in
	1 | [Tt][Rr][Uu][Ee] | [Yy][Ee][Ss]) PURGE=1 ;;
esac

if [ -t 1 ]; then
	BOLD=$'\033[1m'
	DIM=$'\033[2m'
	RED=$'\033[31m'
	GREEN=$'\033[32m'
	YELLOW=$'\033[33m'
	MAUVE=$'\033[38;5;183m'
	RESET=$'\033[0m'
else
	BOLD=""
	DIM=""
	RED=""
	GREEN=""
	YELLOW=""
	MAUVE=""
	RESET=""
fi

info() {
	printf '%s◆%s %s\n' "$MAUVE" "$RESET" "$*"
}

success() {
	printf '%s✔%s %s\n' "$GREEN" "$RESET" "$*"
}

warn() {
	printf '%s!%s %s\n' "$YELLOW" "$RESET" "$*" >&2
}

die() {
	printf '%s✖%s %s\n' "$RED" "$RESET" "$*" >&2
	exit 1
}

usage() {
	cat <<'EOF'
Install, update or uninstall Kuva with Docker Compose.

install.sh bootstraps the Node.js installer, which checks prerequisites,
prompts with Inquirer, writes .env for new installations, builds the images,
starts the stack and verifies the health endpoint. With --update it preserves
the existing .env, rebuilds the images and restarts the stack. With --uninstall
it removes the containers and network; --purge also deletes the named volumes
and .env.

Usage:
  ./install.sh
  ./install.sh --update
  ./install.sh --uninstall
  ./install.sh --uninstall --purge
  KUVA_REPO=owner/fork ./install.sh
  curl -fsSL https://raw.githubusercontent.com/HorizonCode/Kuva/main/install.sh | bash
  curl -fsSL https://raw.githubusercontent.com/HorizonCode/Kuva/main/install.sh | bash -s -- --yes --url https://kuva.example.com

Options:
  --dir PATH       Install directory (default: $HOME/kuva)
  --repo URL       Repository URL or GitHub owner/repo (default: HorizonCode/Kuva)
  --branch NAME    Branch or tag to install (default: main)
  --port PORT      Public port for the Caddy proxy (default: 3001)
  --url URL        Public HTTP(S) origin, for example https://kuva.example.com
  --timeout SECS   Seconds to wait for a healthy install (default: 300)
  --source-dir DIR Use an existing checkout instead of cloning
  --files-dir PATH Store uploads in a host directory
  --update         Update an existing installation in place
  --uninstall      Remove the Kuva containers and network
  --purge          With --uninstall, also delete data volumes and .env
  --no-start       Create .env without building or starting containers
  -y, --yes        Unattended: use flags/defaults, never prompt
  --interactive    Force prompts even when stdout is redirected
  -h, --help       Show this help

Environment:
  KUVA_DIR         Same as --dir
  KUVA_REPO        GitHub owner/repo or clone URL (default: HorizonCode/Kuva)
  KUVA_REPO_URL    Full git clone URL (overrides KUVA_REPO)
  KUVA_BRANCH      Same as --branch
  KUVA_PORT        Same as --port
  KUVA_URL         Same as --url
  KUVA_TIMEOUT     Same as --timeout
  KUVA_SOURCE_DIR  Use an existing checkout instead of cloning
  KUVA_FILES_DIR   Same as --files-dir
  KUVA_UPDATE      Same as --update (1/true/yes)
  KUVA_UNINSTALL   Same as --uninstall (1/true/yes)
  KUVA_PURGE       Same as --purge (1/true/yes)

Node.js 20.17+, 22.13+ or 23.5+ and npm are required. The bootstrap installs
the installer's prompt dependencies into scripts/installer on first use.
Remote installs default to https://github.com/HorizonCode/Kuva.git. The
repository is currently private; clone it with access and run ./install.sh
from the checkout. The curl commands work once it is public.
EOF
}

open_tty() {
	if [ -r /dev/tty ] && [ -w /dev/tty ]; then
		if exec 3<>/dev/tty 2>/dev/null; then
			TTY_FD=3
		fi
	fi
}

prompt_repo() {
	if [ -n "$REPO_INPUT" ]; then return; fi
	REPO_INPUT="$DEFAULT_REPO"
	if [ -z "$TTY_FD" ]; then return; fi
	local answer=""
	printf '  %s◆%s Repository [%s]: ' "$MAUVE" "$RESET" "$REPO_INPUT" >&3
	IFS= read -r -u 3 answer || answer=""
	if [ -n "$answer" ]; then REPO_INPUT="$answer"; fi
}

prompt_dir() {
	if [ -n "$TTY_FD" ] && [ "$DIR_SET" -eq 0 ]; then
		local answer=""
		printf '  %s◆%s Install directory [%s]: ' "$MAUVE" "$RESET" "$INSTALL_DIR" >&3
		IFS= read -r -u 3 answer || answer=""
		if [ -n "$answer" ]; then INSTALL_DIR="$answer"; fi
	fi
}

prompt_branch() {
	if [ -n "$TTY_FD" ] && [ "$BRANCH_SET" -eq 0 ]; then
		local answer=""
		printf '  %s◆%s Branch or tag [%s]: ' "$MAUVE" "$RESET" "$BRANCH" >&3
		IFS= read -r -u 3 answer || answer=""
		if [ -n "$answer" ]; then BRANCH="$answer"; fi
	fi
}

expand_dir() {
	local value="$1"
	case "$value" in
		'~') value="$HOME" ;;
		'~/'*) value="$HOME/${value#\~/}" ;;
	esac
	if [ -z "$value" ]; then die "The install directory cannot be empty."; fi
	case "$value" in
		/*) ;;
		*) value="$PWD/$value" ;;
	esac
	printf '%s\n' "$value"
}

resolve_repo() {
	case "$REPO_INPUT" in
		*://* | git@*) printf '%s\n' "$REPO_INPUT" ;;
		*/*) printf 'https://github.com/%s.git\n' "${REPO_INPUT%.git}" ;;
		*) die "Repository must be a clone URL or GitHub owner/repo." ;;
	esac
}

is_kuva_checkout() {
	local dir="$1"
	[ -f "$dir/docker-compose.yml" ] &&
		[ -f "$dir/.env.example" ] &&
		grep -q '"name"[[:space:]]*:[[:space:]]*"kuva"' "$dir/package.json" 2>/dev/null
}

node_supported() {
	node -e '
		const [major, minor] = process.versions.node.split(".").map(Number);
		const supported =
			major > 23 ||
			(major === 23 && minor >= 5) ||
			(major === 22 && minor >= 13) ||
			(major === 20 && minor >= 17);
		process.exit(supported ? 0 : 1);
	' >/dev/null 2>&1
}

ensure_dependencies() {
	local dir="$1"
	local installer_dir="$dir/scripts/installer"
	if [ ! -f "$installer_dir/index.mjs" ]; then
		die "The checkout at $dir does not contain the Node installer."
	fi
	if [ -f "$installer_dir/node_modules/@inquirer/prompts/package.json" ] &&
		[ -f "$installer_dir/node_modules/inquirer-file-selector/package.json" ]; then
		return
	fi
	command -v npm >/dev/null 2>&1 ||
		die "npm is required to install the installer prompt dependencies (it ships with Node.js)."
	info "Installing installer prompt dependencies..."
	if ! npm install --prefix "$installer_dir" --no-audit --no-fund --no-package-lock \
		--ignore-scripts --loglevel=error; then
		die "Could not install the installer prompt library. Check your network and try again."
	fi
}

run_installer() {
	local dir="$1"
	shift
	local installer="$dir/scripts/installer/index.mjs"
	ensure_dependencies "$dir"
	if [ -n "$TTY_FD" ] && [ "$ASSUME_YES" -ne 1 ]; then
		exec env KUVA_SOURCE_DIR="$dir" KUVA_DIR="$dir" node "$installer" "$@" </dev/tty
	fi
	exec env KUVA_SOURCE_DIR="$dir" KUVA_DIR="$dir" node "$installer" "$@"
}

ARGS=("$@")

while [ $# -gt 0 ]; do
	case "$1" in
		--dir)
			[ $# -ge 2 ] || die "--dir needs a path."
			INSTALL_DIR="$2"
			DIR_SET=1
			shift 2
			;;
		--dir=*)
			INSTALL_DIR="${1#*=}"
			DIR_SET=1
			shift
			;;
		--repo)
			[ $# -ge 2 ] || die "--repo needs a URL or owner/repo."
			REPO_INPUT="$2"
			REPO_SET=1
			shift 2
			;;
		--repo=*)
			REPO_INPUT="${1#*=}"
			REPO_SET=1
			shift
			;;
		--branch)
			[ $# -ge 2 ] || die "--branch needs a name."
			BRANCH="$2"
			BRANCH_SET=1
			shift 2
			;;
		--branch=*)
			BRANCH="${1#*=}"
			BRANCH_SET=1
			shift
			;;
		--source-dir)
			[ $# -ge 2 ] || die "--source-dir needs a path."
			SOURCE_DIR="$2"
			shift 2
			;;
		--source-dir=*)
			SOURCE_DIR="${1#*=}"
			shift
			;;
		--files-dir)
			[ $# -ge 2 ] || die "--files-dir needs a path."
			shift 2
			;;
		--files-dir=*)
			shift
			;;
		--update)
			UPDATE=1
			shift
			;;
		--uninstall)
			UNINSTALL=1
			shift
			;;
		--purge)
			PURGE=1
			shift
			;;
		-y | --yes)
			ASSUME_YES=1
			shift
			;;
		-h | --help)
			usage
			exit 0
			;;
		*)
			shift
			;;
	esac
done

if [ "$UPDATE" -eq 1 ] && [ "$UNINSTALL" -eq 1 ]; then
	die "--update and --uninstall cannot be used together."
fi
if [ "$PURGE" -eq 1 ] && [ "$UNINSTALL" -eq 0 ]; then
	die "--purge can only be used with --uninstall."
fi

if [ "$ASSUME_YES" -ne 1 ]; then
	open_tty
fi

if ! command -v node >/dev/null 2>&1; then
	die "Node.js $INSTALLER_VERSION+ is required for the installer. Install Node.js from https://nodejs.org/ and run this again."
fi
if ! node_supported; then
	die "Node.js $(node --version) is too old. Use Node.js 20.17+, 22.13+ or 23.5+."
fi

LOCAL_SOURCE=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
	SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
	if is_kuva_checkout "$SCRIPT_DIR"; then LOCAL_SOURCE="$SCRIPT_DIR"; fi
fi
if [ -z "$LOCAL_SOURCE" ] && is_kuva_checkout "$PWD"; then LOCAL_SOURCE="$PWD"; fi

if [ -n "$SOURCE_DIR" ]; then
	SOURCE_DIR="$(expand_dir "$SOURCE_DIR")"
	run_installer "$SOURCE_DIR" "${ARGS[@]}"
fi

# A local checkout is the default when no remote source was requested.
if [ -z "$REPO_INPUT" ] && [ "$DIR_SET" -eq 0 ] && [ -n "$LOCAL_SOURCE" ]; then
	run_installer "$LOCAL_SOURCE" "${ARGS[@]}"
fi

# An explicit update or uninstall must use an existing checkout. Prefer the
# selected directory, then a local checkout, then the default install directory.
if [ "$UPDATE" -eq 1 ] || [ "$UNINSTALL" -eq 1 ]; then
	ACTION="update"
	[ "$UNINSTALL" -eq 1 ] && ACTION="uninstall"
	if [ -z "$SOURCE_DIR" ] && [ "$DIR_SET" -eq 0 ] && [ -n "$LOCAL_SOURCE" ]; then
		SOURCE_DIR="$LOCAL_SOURCE"
	fi
	if [ -z "$SOURCE_DIR" ]; then
		INSTALL_DIR="$(expand_dir "$INSTALL_DIR")"
		if is_kuva_checkout "$INSTALL_DIR"; then SOURCE_DIR="$INSTALL_DIR"; fi
	fi
	[ -n "$SOURCE_DIR" ] ||
		die "No existing Kuva installation found at $INSTALL_DIR. Run without --$ACTION to install Kuva."
	run_installer "$SOURCE_DIR" "${ARGS[@]}"
fi

# Existing checkouts are handed to the Node installer, which offers to update them.
if [ -z "$SOURCE_DIR" ] && [ -z "$REPO_INPUT" ]; then
	INSTALL_DIR="$(expand_dir "$INSTALL_DIR")"
	if is_kuva_checkout "$INSTALL_DIR"; then
		run_installer "$INSTALL_DIR" "${ARGS[@]}"
	fi
fi

printf '\n  %s%s%s  %s\n' "$BOLD" "$MAUVE" "Kuva installer" "$RESET"
printf '  %s\n\n' "$DIM──────────────────────────────────────────────────────$RESET"

if [ "$ASSUME_YES" -ne 1 ]; then
	prompt_repo
fi
if [ -z "$REPO_INPUT" ]; then
	REPO_INPUT="$DEFAULT_REPO"
fi

INSTALL_DIR="$(expand_dir "$INSTALL_DIR")"
REPO_URL="$(resolve_repo)"

if is_kuva_checkout "$INSTALL_DIR"; then
	SOURCE_DIR="$INSTALL_DIR"
elif [ -e "$INSTALL_DIR" ] && [ -n "$(ls -A "$INSTALL_DIR" 2>/dev/null || true)" ]; then
	die "$INSTALL_DIR is not empty. Choose another path with --dir/KUVA_DIR."
fi

if [ -z "$SOURCE_DIR" ]; then
	command -v git >/dev/null 2>&1 || die "git is required to download Kuva."

	if [ "$ASSUME_YES" -ne 1 ]; then
		prompt_dir
		prompt_branch
	fi
	INSTALL_DIR="$(expand_dir "$INSTALL_DIR")"

	if [ ! -e "$INSTALL_DIR" ] || [ -z "$(ls -A "$INSTALL_DIR" 2>/dev/null || true)" ]; then
		mkdir -p "$(dirname "$INSTALL_DIR")"
		info "Cloning $REPO_URL (branch $BRANCH)..."
		if ! GIT_TERMINAL_PROMPT=0 git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$INSTALL_DIR"; then
			die "Could not clone $REPO_URL (branch $BRANCH). Check repository access and the branch name, or clone it manually and use --source-dir."
		fi
	fi
	SOURCE_DIR="$INSTALL_DIR"
fi

if ! is_kuva_checkout "$SOURCE_DIR"; then
	die "$SOURCE_DIR does not look like a Kuva checkout. docker-compose.yml, .env.example and the Kuva package.json are required."
fi

run_installer "$SOURCE_DIR" "${ARGS[@]}"
