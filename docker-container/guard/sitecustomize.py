"""Network guard for jPlay's Python media helper, including provider redirects."""
import ipaddress
import socket
import sys

def public_destination(host):
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        return False
    if not addr.is_global or addr.is_multicast or addr.is_reserved or '%' in host:
        return False
    if addr.version == 6:
        return (addr in ipaddress.ip_network('2000::/3')
                and not addr.sixtofour and not addr.teredo)
    return True

def check_connection(event, args):
    if event != 'socket.connect':
        return
    sock, destination = args
    # Require the resolved address. A second resolution after checking a
    # hostname could pick a different target, including a local endpoint.
    if sock.family not in (socket.AF_INET, socket.AF_INET6) or not public_destination(destination[0]):
        raise PermissionError('Only public provider addresses are permitted')

sys.addaudithook(check_connection)
