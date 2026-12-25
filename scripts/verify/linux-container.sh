#!/usr/bin/env bash
# Invoked by linux-install.sh in a fresh disposable container only.
set -euo pipefail
[[ -f /.dockerenv && "$PWD" == /check && "$0" == /check/verify.sh && $EUID == 0 ]]
format=${DESKTOP_LINUX_FORMAT:?}
package="/tmp/dbforester.$format"
previous="/tmp/previous.$format"
[[ -s "$package" && ! -e /opt/DBForester ]]
cat /etc/os-release
uname -m

if [[ "$format" == rpm ]]; then
  rpm -K --nosignature "$package"
  rpm -qp --queryformat '%{NAME} %{VERSION}-%{RELEASE} %{ARCH}\n' "$package"
  rpm -qpR "$package"
  [[ "$(rpm -qp --queryformat '%{ARCH}' "$package")" == "$(uname -m)" ]]
  [[ "$(rpm --eval '%{lua: print(rpm.vercmp("0.1.0~rc.1", "0.1.0"))}')" == -1 ]]
  if [[ "$1" == ubi9 ]]; then
    echo "UBI 9: RPM integrity, dependencies, architecture and version ordering only"
    exit 0
  fi
  if [[ -f "$previous" ]]; then
    [[ "$(rpm -qp --queryformat '%{NAME}.%{ARCH}' "$previous")" == "dbforester.$(uname -m)" ]]
    dnf -y --setopt=install_weak_deps=False install "$previous"
    [[ "$(rpm -q dbforester)" == "$(rpm -qp "$previous")" && "$(rpm -qp "$previous")" != "$(rpm -qp "$package")" ]]
    dnf -y --setopt=install_weak_deps=False upgrade "$package"
    [[ "$(rpm -q dbforester)" == "$(rpm -qp "$package")" ]]
  fi
  dnf -y --setopt=install_weak_deps=False install "$package" xorg-x11-server-Xvfb dbus-daemon util-linux shadow-utils
  [[ "$(rpm -q dbforester)" == "$(rpm -qp "$package")" ]]
  # The post-install script adjusts chrome-sandbox permissions to the running kernel.
  rpm -V --nomode dbforester
elif [[ "$format" == deb ]]; then
  export DEBIAN_FRONTEND=noninteractive
  dpkg-deb -f "$package" Package Version Architecture Depends
  [[ "$(dpkg-deb -f "$package" Architecture)" == "$(dpkg --print-architecture)" ]]
  dpkg --compare-versions 0.1.0~rc.1 lt 0.1.0
  apt-get update
  if [[ -f "$previous" ]]; then
    [[ "$(dpkg-deb -f "$previous" Package)" == dbforester ]]
    [[ "$(dpkg-deb -f "$previous" Architecture)" == "$(dpkg --print-architecture)" ]]
    dpkg --compare-versions "$(dpkg-deb -f "$previous" Version)" lt "$(dpkg-deb -f "$package" Version)"
    apt-get install -y --no-install-recommends "$previous"
    [[ "$(dpkg-query -W -f='${Version}' dbforester)" == "$(dpkg-deb -f "$previous" Version)" ]]
  fi
  apt-get install -y --no-install-recommends "$package" xvfb dbus-x11 util-linux passwd
  [[ "$(dpkg-query -W -f='${Version}' dbforester)" == "$(dpkg-deb -f "$package" Version)" ]]
  apt-get check
else
  exit 1
fi

entry=/usr/share/applications/dbforester.desktop
binary=/opt/DBForester/dbforester
check_entry() {
  [[ -x "$binary" && "$(readlink -f /usr/bin/dbforester)" == "$binary" ]] || {
    echo "Invalid command link after $1: /usr/bin/dbforester" >&2
    exit 1
  }
}
check_entry install
grep -Fx 'Name=DBForester' "$entry"
grep -Fx 'Icon=dbforester' "$entry"
grep -F "$binary" "$entry"
grep -Fx 'StartupWMClass=dbforester' "$entry"
test -n "$(find /usr/share/icons/hicolor -name dbforester.png -size +0c -print -quit)"

useradd -m tester
runuser -u tester -- env ELECTRON_RUN_AS_NODE=1 "$binary" -p 'process.arch'
install -d -m 1777 /tmp/.X11-unix
mkdir -p artifacts/desktop
chown tester artifacts/desktop
runuser -u tester -- env DESKTOP_EXECUTABLE="$binary" DISPLAY=:91 dbus-run-session -- bash -es <<'EOF'
  Xvfb "$DISPLAY" -screen 0 1440x960x24 -nolisten tcp &
  display_pid=$!
  trap 'kill "$display_pid"' EXIT
  for i in {1..100}; do [[ -S /tmp/.X11-unix/X91 ]] && break; sleep 0.1; done
  node --import tsx scripts/verify/desktop-platform.ts
EOF
cp artifacts/desktop/platform-*/platform-results.json /tmp/platform-results.json
sha256sum artifacts/desktop/platform-*/data/{dbforester.sqlite3,instance.json} > /tmp/user-data.sha256
if [[ "$format" == deb ]]; then
  apt-get install -y --reinstall --no-install-recommends "$package"
else
  dnf -y reinstall "$package"
fi
check_entry reinstall
sha256sum -c /tmp/user-data.sha256
if [[ "$format" == deb ]]; then
  apt-get remove -y dbforester
else
  dnf -y --setopt=clean_requirements_on_remove=False remove dbforester
fi
[[ ! -e "$binary" && ! -e "$entry" && ! -e /usr/bin/dbforester && ! -L /usr/bin/dbforester ]]
test -z "$(find /usr/share/icons/hicolor -name dbforester.png -print -quit)"
sha256sum -c /tmp/user-data.sha256
echo "Passed installation, desktop smoke test, reinstall, removal and data retention"
