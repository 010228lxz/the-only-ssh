"""Disposable loopback SSH server for the Rust keyboard-interactive test."""
import socket
import sys
import paramiko


class Server(paramiko.ServerInterface):
    primary = False
    round = 0

    def get_allowed_auths(self, username):
        if self.primary or mode == "interactive":
            return "keyboard-interactive"
        return mode

    def check_auth_password(self, username, password):
        if mode == "password" and password == "test-primary":
            self.primary = True
            return paramiko.AUTH_PARTIALLY_SUCCESSFUL
        return paramiko.AUTH_FAILED

    def check_auth_publickey(self, username, key):
        if mode == "publickey" and key.asbytes() == client.asbytes():
            self.primary = True
            return paramiko.AUTH_PARTIALLY_SUCCESSFUL
        return paramiko.AUTH_FAILED

    def check_auth_interactive(self, username, submethods):
        if mode != "interactive" and not self.primary:
            return paramiko.AUTH_FAILED
        return paramiko.InteractiveQuery("Test", "First round", ("Account", True), ("PIN", False))

    def check_auth_interactive_response(self, responses):
        if not self.round and responses == ["demo", "1234"]:
            self.round = 1
            return paramiko.InteractiveQuery("Test", "Second round", ("Code", False))
        if self.round and responses == ["456789"]:
            return paramiko.AUTH_SUCCESSFUL
        return paramiko.AUTH_FAILED


mode = sys.argv[1]
client = paramiko.RSAKey.generate(2048)
client.write_private_key_file(sys.argv[2])
key = paramiko.RSAKey.generate(2048)
with socket.socket() as listener:
    listener.bind(("127.0.0.1", 0))
    listener.listen(1)
    listener.settimeout(10)
    print(listener.getsockname()[1], key.fingerprint, flush=True)
    sock, _ = listener.accept()
    with paramiko.Transport(sock) as transport:
        transport.add_server_key(key)
        transport.start_server(server=Server())
        transport.join(12)
