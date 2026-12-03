#!/usr/bin/env bash
# Executed by a short-lived, network-none helper with only this run mounted.
set -euo pipefail
umask 077
cd /run/rf-admin
case $1 in
  init)
    install -d -o 999 -g "$2" -m 2750 owner hop
    chmod 2750 owner hop
    install -d -o 999 -g 999 -m 0700 config
    ;;
  sockets)
    rm -f -- owner/owner.sock hop/api.sock
    ;;
  prepare)
    host_uid=$2 host_gid=$3 workspace=$4 port=$5
    [[ ! -e config/ingress.json && ! -e gateway/work.key ]]
    cert(){
      openssl req -x509 -newkey ed25519 -keyout "$1.key" -out "$1.crt" -noenc -days 1 -subj "/CN=rizzforge-$2" \
        -addext "extendedKeyUsage=$3" -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,digitalSignature,keyCertSign' >/dev/null 2>&1
    }
    fingerprint(){ openssl x509 -in "$1" -outform DER | sha256sum | cut -d' ' -f1; }
    cert config/server ingress serverAuth
    for mode in enroll work; do
      cert "gateway/$mode" "$mode" clientAuth
      install -o 999 -g 999 -m 0600 "gateway/$mode.crt" "config/$mode.crt"
      chown "$host_uid:$host_gid" "gateway/$mode."{crt,key}
    done
    fingerprint config/server.crt >gateway/server-pin
    chown "$host_uid:$host_gid" gateway/server-pin
    enroll_pin=$(fingerprint config/enroll.crt); work_pin=$(fingerprint config/work.crt)
    printf '{"socket":"/run/rf-hop/api.sock","certFile":"/run/rf-config/server.crt","keyFile":"/run/rf-config/server.key","enrollCertFile":"/run/rf-config/enroll.crt","workCertFile":"/run/rf-config/work.crt","workspace":"%s","origin":"http://127.0.0.1:%s","enrollSHA256":"%s","workSHA256":"%s"}\n' \
      "$workspace" "$port" "$enroll_pin" "$work_pin" > config/ingress.json
    chown 999:999 config/{ingress.json,server.crt,server.key}
    ;;
  scrub)
    rm -rf -- owner hop config
    ;;
  *) exit 2 ;;
esac
