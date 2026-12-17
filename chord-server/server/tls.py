"""Pure-Python self-signed X.509 certificate generator for local HTTPS/WSS."""

from __future__ import annotations

import datetime as dt
import ipaddress
import socket
from pathlib import Path
from typing import Optional

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID


def get_lan_ipv4_addresses() -> list[str]:
    """Discover active private IPv4 addresses on this machine."""
    found: set[str] = set()

    # Probe routing table via UDP socket (does not transmit packets)
    for target in ("192.168.1.1", "10.0.0.1", "8.8.8.8"):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                s.connect((target, 80))
                ip = s.getsockname()[0]
                if ip and not ip.startswith("127.") and not ip.startswith("169.254."):
                    found.add(ip)
        except OSError:
            pass

    # Also check hostname resolution
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, family=socket.AF_INET):
            ip = info[4][0]
            try:
                addr = ipaddress.ip_address(ip)
                if addr.is_private and not addr.is_loopback and not addr.is_link_local:
                    found.add(ip)
            except ValueError:
                pass
    except OSError:
        pass

    return sorted(found)


def _cert_matches_requirements(cert_path: Path, expected_ips: set[str]) -> bool:
    if not cert_path.exists():
        return False
    try:
        cert = x509.load_pem_x509_certificate(cert_path.read_bytes())
        now = dt.datetime.now(dt.timezone.utc)
        if cert.not_valid_after_utc < now + dt.timedelta(days=7):
            return False
        san = cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        cert_ips = {str(ip) for ip in san.get_values_for_type(x509.IPAddress)}
        return expected_ips.issubset(cert_ips)
    except Exception:
        return False


def ensure_self_signed_cert(
    certs_dir: Path,
    extra_ips: Optional[list[str]] = None,
    regen: bool = False,
) -> tuple[Path, Path, list[str]]:
    """Ensure cert.pem and key.pem exist with SANs for localhost, 127.0.0.1, and LAN IPs."""
    certs_dir.mkdir(parents=True, exist_ok=True)
    cert_path = certs_dir / "cert.pem"
    key_path = certs_dir / "key.pem"

    lan_ips = get_lan_ipv4_addresses()
    all_ips = sorted({"127.0.0.1", *lan_ips, *(extra_ips or [])})

    if not regen and key_path.exists() and _cert_matches_requirements(cert_path, set(all_ips)):
        return cert_path, key_path, lan_ips

    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    subject = issuer = x509.Name(
        [
            x509.NameAttribute(NameOID.COMMON_NAME, "piano-chord-server.local"),
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, "Piano Chord Server (LAN)"),
        ]
    )

    san_entries: list[x509.GeneralName] = [
        x509.DNSName("localhost"),
        x509.DNSName("piano-chord-server.local"),
    ]
    for ip_str in all_ips:
        san_entries.append(x509.IPAddress(ipaddress.ip_address(ip_str)))

    now = dt.datetime.now(dt.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(private_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=365))
        .add_extension(x509.SubjectAlternativeName(san_entries), critical=False)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                key_encipherment=True,
                content_commitment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=False,
                crl_sign=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(
            x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]),
            critical=False,
        )
        .sign(private_key, hashes.SHA256())
    )

    key_path.write_bytes(
        private_key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
    )
    cert_path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    return cert_path, key_path, lan_ips
