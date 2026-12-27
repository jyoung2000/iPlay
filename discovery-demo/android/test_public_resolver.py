"""Exercise the packaged command loop without contacting an external service."""
import io
import json
from pathlib import Path
import runpy
import sys
import unittest
from unittest.mock import Mock, patch

SCRIPT = Path(__file__).parent / "app/src/main/assets/resolve-public.py"
URL = "https://music.youtube.com/watch?v=QnkKrFKaqW4"


class PublicResolverTest(unittest.TestCase):
    def run_helper(self, inputs, resolve):
        dl = Mock()
        dl.utils.DownloadError = ValueError
        client = dl.YoutubeDL.return_value
        client.__enter__ = Mock(return_value=client)
        client.__exit__ = Mock(return_value=False)
        client.extract_info.side_effect = resolve
        output = io.StringIO()
        with patch.dict(sys.modules, {"yt_dlp": dl, "yt_dlp.extractor.youtube": Mock()}), \
                patch.object(sys, "path", sys.path.copy()), \
                patch.object(sys, "argv", [str(SCRIPT), "fixture", "test"]), \
                patch.object(sys, "stdin", io.StringIO("\n".join(inputs))), \
                patch.object(sys, "stdout", output):
            runpy.run_path(str(SCRIPT))
        return dl, output.getvalue().splitlines()

    def test_public_only_and_cookie_reset(self):
        def resolve(url, download):
            self.assertFalse(download)
            return {"url": "https://example.invalid/audio", "ext": "opus", "secret": "not returned"}

        dl, lines = self.run_helper(["file:///local", URL + "&x=1", URL, URL], resolve)
        self.assertEqual(lines[:2], ["invalid", "invalid"])
        self.assertEqual(len(lines), 4)
        for line in lines[2:]:
            self.assertEqual(json.loads(line)["ext"], "opus")
            self.assertNotIn("secret", line)
        self.assertEqual(dl.YoutubeDL.return_value.extract_info.call_count, 2)
        self.assertEqual(dl.YoutubeDL.return_value.cookiejar.clear.call_count, 2)

    def test_provider_errors_are_distinct_and_do_not_leak(self):
        errors = iter(["ERROR: [youtube] Confirm your age", "ERROR: HTTP Error 429",
                       "ERROR: [youtube] not a bot", "ERROR: unrelated private details"])

        def resolve(url, download):
            logger = sys.modules["yt_dlp"].YoutubeDL.call_args.args[0]["logger"]
            logger.error(next(errors))
            raise ValueError("private details")

        dl, lines = self.run_helper([URL] * 4, resolve)
        self.assertEqual(lines, ["age", "limited", "limited", "unavailable"])
        self.assertEqual(dl.YoutubeDL.return_value.cookiejar.clear.call_count, 4)


if __name__ == "__main__":
    unittest.main()
