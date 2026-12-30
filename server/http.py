"""Waitress buffers bodies before WSGI. Raise its ceiling only for file uploads."""
from copy import copy

from waitress.channel import HTTPChannel
from waitress.parser import HTTPRequestParser
from waitress.server import create_server


def serve(app, port):
    routes = app.url_map.bind("localhost")

    class Parser(HTTPRequestParser):
        def parse_header(self, header_plus):
            super().parse_header(header_plus)
            if (self.command == "POST" and self.headers.get("CONTENT_TYPE") == "application/octet-stream"
                    and self.path.startswith("/api/attachments/") and not self.query
                    and routes.test(self.path, method="POST") and self.path.endswith("/upload")):
                # Waitress 3.0.2 rejects >= max_request_body_size. Never mutate
                # the shared adjustments or raise the next keep-alive request's limit.
                self.adj = copy(self.adj)
                self.adj.max_request_body_size = app.config["FILE_LIMIT"] + 1

    class Channel(HTTPChannel):
        parser_class = Parser

    server = create_server(app, host="127.0.0.1", port=port, max_request_body_size=16384,
                           expose_tracebacks=False, ident="TradeFinance")
    server.channel_class = Channel
    server.run()
