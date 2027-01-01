"""Run with a local development inbox and Python Playwright. Creates sample data."""
import json
import os
import subprocess
import time
from pathlib import Path
from uuid import uuid4
from playwright.sync_api import sync_playwright

origin = os.getenv("WEB_URL", "http://localhost:3000").rstrip("/")
if not origin.startswith(("http://localhost:", "http://127.0.0.1:")):
    raise ValueError("Use a disposable local server")
email = f"{uuid4()}@example.org"
password = str(uuid4())


def verification_fragment():
    for _ in range(50):
        if os.getenv("TEST_INBOX"):
            inbox = Path(os.environ["TEST_INBOX"])
            content = inbox.read_text() if inbox.exists() else ""
        else:
            result = subprocess.run(
                ["docker", "compose", "exec", "-T", "backend", "cat", "/tmp/agrifarm-inbox.jsonl"],
                text=True, capture_output=True, check=False,
            )
            content = result.stdout
        for line in content.splitlines():
            if email in line:
                return json.loads(line)["url"].split("#", 1)[1]
        time.sleep(0.3)
    raise TimeoutError("No local message arrived")


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
    page = browser.new_page(viewport={"width": 1440, "height": 920})
    page.set_default_timeout(30000)

    def button(label):
        page.get_by_role("button", name=label, exact=True).first.click()

    page.goto(origin)
    button("Create a workspace")
    page.locator("[name=name]").fill("Terry Brown")
    page.locator("[name=organization]").fill("Pine Farm")
    page.locator("[type=email]").fill(email)
    page.locator("button[type=submit]").click()
    page.get_by_text("Check your inbox").wait_for()
    fragment = verification_fragment()
    page.set_viewport_size({"width": 390, "height": 844})
    page.goto("about:blank")
    page.goto(origin + "/#" + fragment)
    page.get_by_text("Verify your email").wait_for()
    page.locator("[name=password]").fill(password)
    page.locator("[name=confirm]").fill(password)
    page.locator("button[type=submit]").click()
    page.get_by_text("Pine Farm", exact=True).first.wait_for()
    page.reload()
    page.get_by_text("Pine Farm", exact=True).first.wait_for()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.set_viewport_size({"width": 1440, "height": 920})
    button("Farmers")
    button("Add Farmer")
    page.get_by_placeholder("e.g. Ramesh Kumar").fill("Priya Farms")
    button("Save Record")
    page.get_by_text("Priya Farms", exact=True).first.wait_for()
    button("Farms")
    button("Add Farm")
    page.get_by_placeholder("e.g. Green Valley Farm").fill("East Grove")
    page.get_by_placeholder("e.g. 25.5").fill("15.5")
    page.locator("select").last.select_option(index=1)
    button("Save Record")
    page.get_by_text("East Grove", exact=True).first.wait_for()
    button("Reports & Analytics")
    page.get_by_text("East Grove", exact=True).first.wait_for()
    with page.expect_download() as download:
        button("Download CSV")
    assert b"East Grove" in download.value.path().read_bytes()
    browser.close()
    print("Passed signup, mail redemption, mobile session, linked records and CSV export")
