#!/usr/bin/env python3
"""Build the data file for the U.S. federal AI regulation tracker.

Source: Federal Register API (https://www.federalregister.gov/developers/documentation/api/v1).
No API key is needed. Each record links to its Regulations.gov docket when the
Federal Register reports one.

Pipeline
  1. Candidate pool: keyword searches of the full Federal Register text for
     AI terms, limited to proposed rules, final rules, notices, and
     presidential documents published on or after START_DATE.
  2. Screening (see CRITERIA below), with full-text mention counts cached in
     tools/ai-tracker/cache/fulltext_counts.json so each document is read once.
  3. Coding: stage, document form, issuing agencies, joint action, topics,
     and rulemaking thread (RIN).
  4. Manual overrides from tools/ai-tracker/overrides.csv.
  5. Output: static/ai-tracker/ai_regulations.json and .csv.

Usage
  python tools/ai-tracker/update.py                 # fetch from the API
  python tools/ai-tracker/update.py --raw dump.json # build from a saved dump
"""

import argparse
import csv
import datetime as dt
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
TOOL_DIR = os.path.join(ROOT, "tools", "ai-tracker")
CACHE_PATH = os.path.join(TOOL_DIR, "cache", "fulltext_counts.json")
OVERRIDES_PATH = os.path.join(TOOL_DIR, "overrides.csv")
OUT_DIR = os.path.join(ROOT, "static", "ai-tracker")

API = "https://www.federalregister.gov/api/v1"
START_DATE = "2015-01-01"
USER_AGENT = "joycehma.com AI regulation tracker (academic, non-commercial)"

SEARCH_TERMS = [
    '"artificial intelligence"', '"machine learning"', '"generative AI"',
    '"automated decision"', '"algorithmic"', '"large language model"',
    '"deepfake"', '"automated valuation model"', '"predictive data analytics"',
    '"AI model"', '"deep learning"', '"neural network"', '"AI system"',
    '"AI systems"',
]
DOC_TYPES = ["RULE", "PRORULE", "NOTICE", "PRESDOCU"]
FIELDS = [
    "document_number", "title", "type", "subtype", "action", "abstract",
    "agencies", "publication_date", "html_url", "docket_ids",
    "regulation_id_numbers", "regulations_dot_gov_info", "significant",
    "comments_close_on", "effective_on", "citation", "executive_order_number",
    "raw_text_url",
]

# A full-text mention count at or above this value admits a proposed or final
# rule whose title and summary do not mention AI.
FULLTEXT_MIN_MENTIONS = 10
# Bump when AI_PHRASES changes so cached full-text counts are recomputed.
COUNT_VERSION = 1

# ---------------------------------------------------------------- patterns
AI_PHRASES = (
    r"artificial intelligence|machine[- ]learning|generative (?:AI|artificial)"
    r"|large language models?|deepfakes?|deep learning|neural networks?"
    r"|automated decision[- ]?making|automated decision (?:systems?|tools?)"
    r"|algorithmic (?:discrimination|decision|bias|pricing|systems?|tools?|models?)"
    r"|predictive (?:data )?analytics|automated valuation models?|algorithm transparency"
    r"|\bAI[- ](?:models?|systems?|tools?|technolog\w*|governance|risks?|chips?"
    r"|applications?|enabled|generated|safety|developers?|deployers?|diffusion"
    r"|action plan|infrastructure|use)\b"
)
AI_RE = re.compile(AI_PHRASES, re.I)
BARE_AI_RE = re.compile(r"\bAI\b")
AVIAN_RE = re.compile(r"avian|influenza|poultry|artificial insemination", re.I)

EARLY_NOTICE_RE = re.compile(
    r"request for (?:information|comments?|input|public (?:input|comments?))"
    r"|notice of inquiry|solicitation of (?:comments|input)"
    r"|advance notice of proposed rulemaking", re.I)
NOTICE_EXCLUDE_RE = re.compile(
    r"information collection|paperwork reduction|meeting|hearing|webinar"
    r"|workshop|listening session|grant|funding opportunit|award|charter"
    r"|privacy act of 1974|system of records|exemption|petition|advisory committee"
    r"|forum|roundtable|nominations|cooperative research|licens|establishment of"
    r"|consent order|consent agreement|settlement", re.I)
GUIDANCE_RE = re.compile(
    r"guidance|guidelines|discussion paper|policy statement|circular|interpret"
    r"|declaratory|advisory opinion", re.I)
PROCEDURAL_RE = re.compile(
    r"correct|extension of (?:the )?comment period|reopening of (?:the )?comment"
    r"|public (?:meeting|hearing)|delay of (?:the )?effective date"
    r"|technical amendment|information collection|announcement of|petition|briefing"
    r"|extension of (?:the )?compliance date",
    re.I)
WITHDRAW_RE = re.compile(r"withdraw|rescission|rescind|revocation|repeal", re.I)

TOPICS = [
    ("National security & export controls",
     r"export|dual[- ]use|national security|foreign adversar|semiconductor"
     r"|computing cluster|information and communications technology|(?-i:\\bICTS\\b)"
     r"|advanced computing|entity list|outbound investment|countries of concern"
     r"|\bdefense\b|cyber-enabled|infrastructure as a service|foundation models?", ["industry-and-security-bureau", "defense-department",
                   "investment-security-office"]),
    ("Health care & life sciences",
     r"health|medical|clinical|patient|medicare|medicaid|drug|device|hospital"
     r"|\bbiolog|pharmac|1557",
     ["health-and-human-services-department", "food-and-drug-administration",
      "centers-for-medicare-medicaid-services", "national-coordinator-for-health-information-technology",
      "veterans-affairs-department"]),
    ("Financial services",
     r"\bbank|\bcredit\b|\blend(?:ers?|ing)\b|broker|investment advis|\bsecurities\b"
     r"|valuation|mortgage|\binsur(?:ance|ers?)\b|\bfinancial\b|\bloans?\b|underwrit|\btrading\b",
     ["securities-and-exchange-commission", "consumer-financial-protection-bureau",
      "federal-deposit-insurance-corporation", "federal-reserve-system",
      "comptroller-of-the-currency", "national-credit-union-administration",
      "federal-housing-finance-agency", "commodity-futures-trading-commission"]),
    ("Consumer protection & fraud",
     r"impersonat|fraud|robocall|deceptive|consumer protection|unfair|scam"
     r"|fake reviews|testimonial|voice clon",
     ["federal-trade-commission"]),
    ("Elections & communications",
     r"\belection|\bcampaign|\bpolitical\b|broadcast|telephone|robocall|robotext"
     r"|telecommunications|broadband",
     ["federal-communications-commission", "federal-election-commission"]),
    ("Employment & civil rights",
     r"\bemploy(?:ment|ees?|ers?)\b|\bworkers?\b|\blabor\b|workplace|hiring|discriminat|civil rights|disabilit"
     r"|equal opportunity|fair housing|tenant|1557",
     ["equal-employment-opportunity-commission", "labor-department",
      "federal-contract-compliance-programs-office"]),
    ("Intellectual property",
     r"copyright|patent|trademark|inventor", ["patent-and-trademark-office",
                                              "copyright-office-library-of-congress"]),
    ("Transportation & autonomous systems",
     r"vehicle|aviation|aircraft|automated driving|unmanned|drone|transport"
     r"|motor carrier|railroad|maritime|vessel",
     ["transportation-department", "national-highway-traffic-safety-administration",
      "federal-aviation-administration"]),
    ("Government use & procurement",
     r"federal acquisition|procurement|acquisition regulation|contractor"
     r"|federal agenc(?:y|ies)'? use|use of artificial intelligence by"
     r"|government use|federal workforce",
     ["general-services-administration", "management-and-budget-office"]),
    ("Privacy & data security",
     r"privacy|personal data|personal information|data security|cybersecurity"
     r"|sensitive data|biometric|bulk .*data|surveillance", []),
    ("Education", r"\beducation|\bstudents?\b|\bschools?\b", ["education-department"]),
    ("Energy & infrastructure",
     r"\benergy\b|\belectric(?:ity|al)?\b|\bgrid\b|data cent|power plant|\bnuclear\b|\butilit(?:y|ies)\b",
     ["energy-department", "federal-energy-regulatory-commission",
      "nuclear-regulatory-commission"]),
]
DEFAULT_TOPIC = "AI governance & standards"
GOVERNANCE_RE = re.compile(
    r"standard|framework|risk management|governance|safety|trustworth"
    r"|evaluation|accountab|action plan|innovation|research and development"
    r"|national (?:ai|artificial)", re.I)
TOPIC_RES = [(name, re.compile(pat, re.I), set(slugs)) for name, pat, slugs in TOPICS]

CRITERIA = {
    "source": "Federal Register API (federalregister.gov), all federal agencies; "
              "Regulations.gov docket links where the Federal Register reports one.",
    "period": f"Documents published on or after {START_DATE}.",
    "candidate_pool": "Full-text Federal Register searches for: " + ", ".join(SEARCH_TERMS) + ".",
    "inclusion": [
        "Proposed and final rules: included when an AI term appears in the title or summary, "
        f"or when the full text mentions AI terms at least {FULLTEXT_MIN_MENTIONS} times.",
        "Early-stage actions: advance notices of proposed rulemaking, and notices that request "
        "information, input, or comment or open an inquiry, when an AI term appears in the title or summary.",
        "Guidance: agency guidance, interpretive rules, and policy statements (final or draft) "
        "when an AI term appears in the title, or in the summary for documents published as rules.",
        "Excluded: corrections, comment-period extensions, meeting announcements, information "
        "collections, grants, and Privacy Act notices.",
        "Presidential documents mentioning AI in the title or summary are shown as context, "
        "not counted as agency actions.",
    ],
    "ai_terms": "artificial intelligence; machine learning; generative AI; large language "
                "model; deepfake; deep learning; neural network; automated decision-making; "
                "algorithmic discrimination, decisions, bias, pricing, systems, tools, or models; "
                "predictive (data) analytics; automated valuation model; AI models, systems, "
                "tools, and similar compounds.",
}


# ---------------------------------------------------------------- helpers
def http_get(url, as_json=True, tries=5):
    for attempt in range(tries):
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                body = r.read().decode("utf-8", "replace")
                return json.loads(body) if as_json else body
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt < tries - 1:
                time.sleep(30 * (attempt + 1))
                continue
            raise
        except urllib.error.URLError:
            if attempt < tries - 1:
                time.sleep(10 * (attempt + 1))
                continue
            raise


def fetch_candidates():
    docs = {}
    fq = "&".join("fields[]=" + f for f in FIELDS)
    for term in SEARCH_TERMS:
        for ty in DOC_TYPES:
            page = 1
            while True:
                url = (f"{API}/documents.json?per_page=1000&page={page}&{fq}"
                       f"&conditions[term]={urllib.parse.quote(term)}"
                       f"&conditions[type][]={ty}"
                       f"&conditions[publication_date][gte]={START_DATE}&order=oldest")
                j = http_get(url)
                for d in j.get("results", []):
                    docs[d["document_number"]] = d
                if not j.get("next_page_url"):
                    break
                page += 1
                time.sleep(1)
    return docs


def fetch_agency_index():
    out = {}
    for a in http_get(f"{API}/agencies.json"):
        out[a["id"]] = {"name": a.get("name"), "short_name": a.get("short_name"),
                        "slug": a.get("slug"), "parent_id": a.get("parent_id")}
    return out


def count_mentions(text):
    phr = len(AI_RE.findall(text))
    bare = len(BARE_AI_RE.findall(text)) if re.search(r"artificial intelligence \(AI\)", text, re.I) else 0
    return max(phr, bare)


def ai_in(text):
    if not text:
        return False
    if AI_RE.search(text):
        return True
    return bool(BARE_AI_RE.search(text)) and not AVIAN_RE.search(text)


def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def load_overrides():
    out = {}
    if not os.path.exists(OVERRIDES_PATH):
        return out
    with open(OVERRIDES_PATH, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            num = (row.get("document_number") or "").strip()
            if num and not num.startswith("#"):
                out[num] = {k: (v or "").strip() for k, v in row.items()}
    return out


# ---------------------------------------------------------------- coding
def stage_and_form(d):
    action = (d.get("action") or "")
    title = d.get("title") or ""
    both = action + " " + title
    ty = d["type"]
    if WITHDRAW_RE.search(action) or (ty != "Notice" and re.match(r"(?:withdrawal|rescission)", title, re.I)):
        return "Withdrawn", "Withdrawal or rescission"
    if ty == "Notice":
        if GUIDANCE_RE.search(both) and not EARLY_NOTICE_RE.search(title):
            return "Guidance", "Draft guidance" if re.search(r"draft", both, re.I) else "Guidance"
        if re.search(r"notice of inquiry", both, re.I):
            return "Early stage", "Notice of inquiry"
        if re.search(r"request for information", both, re.I):
            return "Early stage", "Request for information"
        return "Early stage", "Request for comment"
    if ty == "Proposed Rule":
        if GUIDANCE_RE.search(action):
            return "Guidance", "Draft guidance"
        if re.search(r"advance notice", action, re.I):
            return "Early stage", "Advance notice of proposed rulemaking"
        if (re.search(r"request for (?:information|comment)|notice of inquiry", action, re.I)
                and not re.match(r"\s*(?:notice of )?proposed rule", action, re.I)):
            return "Early stage", "Request for information"
        if re.search(r"supplemental", action, re.I):
            return "Proposed", "Supplemental proposed rule"
        return "Proposed", "Proposed rule"
    if ty == "Rule":
        if re.search(r"interim final", action, re.I):
            return "Final", "Interim final rule"
        if re.search(r"direct final", action, re.I):
            return "Final", "Direct final rule"
        if re.match(r"\s*final rule", action, re.I):
            return "Final", "Final rule"
        if GUIDANCE_RE.search(action) or re.match(r"[^;:]*\bguidance\b", title, re.I):
            if re.search(r"proposed|draft", action, re.I):
                return "Guidance", "Draft guidance"
            return "Guidance", "Guidance or interpretive rule"
        return "Final", "Final rule"
    return None, None


def agencies_of(d, agency_index):
    raw = [a for a in d.get("agencies") or [] if a]
    ids = {a.get("id") for a in raw if a.get("id")}
    parents = {a.get("parent_id") for a in raw if a.get("parent_id")}
    leaves, roots = [], []
    for a in raw:
        aid = a.get("id")
        if aid and aid in parents:
            continue  # parent department listed alongside its sub-agency
        info = agency_index.get(aid, {}) if aid else {}
        name = a.get("name") or info.get("name") or (a.get("raw_name") or "").title()
        short = info.get("short_name") or ""
        parent_name = ""
        root_id = aid
        pid = a.get("parent_id") or info.get("parent_id")
        while pid:
            root_id = pid
            pinfo = agency_index.get(pid, {})
            parent_name = pinfo.get("name") or parent_name
            pid = pinfo.get("parent_id")
        entry = {"name": name, "short": short, "slug": a.get("slug") or info.get("slug") or "",
                 "parent": parent_name if parent_name and parent_name != name else ""}
        if entry["name"] and entry["name"] not in [x["name"] for x in leaves]:
            leaves.append(entry)
        roots.append(root_id or name)
    # A department's "Office of the Secretary" listed with other agencies is the
    # same department, not a co-issuer.
    if len(leaves) > 1:
        kept = [x for x in leaves if not re.match(r"office of the secretary$", x["name"], re.I)]
        if kept:
            leaves = kept
    return leaves, len(set(roots))


def topics_of(d, agencies):
    text = " ".join([d.get("title") or "", d.get("abstract") or ""])
    slugs = {a["slug"] for a in agencies}
    found = []
    for name, rx, aslugs in TOPIC_RES:
        if rx.search(text) or slugs & aslugs:
            found.append(name)
    title = d.get("title") or ""
    if not found or (GOVERNANCE_RE.search(title) and ai_in(title)):
        found.append(DEFAULT_TOPIC)
    return found


def docket_link(d):
    info = d.get("regulations_dot_gov_info") or {}
    did = info.get("docket_id")
    if did:
        return did, f"https://www.regulations.gov/docket/{did}", info.get("comments_count")
    return None, None, None


# ---------------------------------------------------------------- main
def build(docs, counts, agency_index, overrides):
    records, context = [], []
    for num, d in docs.items():
        ty = d.get("type")
        title, abstract, action = d.get("title") or "", d.get("abstract") or "", d.get("action") or ""
        in_head = ai_in(title) or ai_in(abstract)
        ov = overrides.get(num, {})
        decision = ov.get("decision", "").lower()

        if ty == "Presidential Document":
            if in_head and decision != "exclude":
                context.append({
                    "id": num, "date": d["publication_date"], "title": title,
                    "eo": d.get("executive_order_number"), "url": d.get("html_url"),
                })
            continue

        basis = None
        if ty in ("Rule", "Proposed Rule"):
            if PROCEDURAL_RE.search(action) and decision != "include":
                continue
            if ai_in(title):
                basis = "Title"
            elif ai_in(abstract):
                basis = "Summary"
            elif counts.get(num, {}).get("n", 0) >= FULLTEXT_MIN_MENTIONS:
                basis = "Full text"
        elif ty == "Notice":
            head = title + " " + action
            if NOTICE_EXCLUDE_RE.search(title) or PROCEDURAL_RE.search(action):
                pass
            elif in_head and EARLY_NOTICE_RE.search(head):
                basis = "Title" if ai_in(title) else "Summary"
            elif ai_in(title) and GUIDANCE_RE.search(head):
                basis = "Title"

        if decision == "exclude":
            continue
        if decision == "include" and basis not in ("Title", "Summary"):
            basis = "Manual"
        if not basis:
            continue

        stage, form = stage_and_form(d)
        if not stage:
            continue
        agencies, n_roots = agencies_of(d, agency_index)
        topics = topics_of(d, agencies)
        if ov.get("topics"):
            topics = [t.strip() for t in ov["topics"].split(";") if t.strip()]
        docket_id, docket_url, n_comments = docket_link(d)
        records.append({
            "id": num,
            "date": d["publication_date"],
            "year": int(d["publication_date"][:4]),
            "title": title,
            "summary": abstract,
            "type": ty,
            "action": action,
            "stage": stage,
            "form": form,
            "agencies": agencies,
            "joint": len(agencies) > 1,
            "cross_department": n_roots > 1 and len(agencies) > 1,
            "topics": topics,
            "basis": basis,
            "mentions": counts.get(num, {}).get("n"),
            "significant": bool(d.get("significant")),
            "rin": d.get("regulation_id_numbers") or [],
            "docket": docket_id,
            "docket_url": docket_url,
            "comments": n_comments,
            "comments_close": d.get("comments_close_on"),
            "effective": d.get("effective_on"),
            "citation": d.get("citation"),
            "url": d.get("html_url"),
            "note": ov.get("note", ""),
        })

    # Links to AI executive orders cited in the title or summary.
    eo_nums = {str(c["eo"]) for c in context if c.get("eo")}
    for r in records:
        cited = re.findall(r"Executive Order\s+(?:No\.\s*)?\(?(?:E\.O\.\s*)?(\d{5})", r["title"] + " " + r["summary"])
        cited += re.findall(r"\bE\.?O\.?\s+(\d{5})", r["title"] + " " + r["summary"])
        r["eo_refs"] = sorted({n for n in cited if n in eo_nums})
    for c in context:
        c["cited_by"] = sum(1 for r in records if str(c.get("eo")) in r["eo_refs"])

    # Rulemaking threads: documents sharing a Regulation Identifier Number.
    by_rin = {}
    for r in records:
        for rin in r["rin"]:
            by_rin.setdefault(rin, []).append(r["id"])
    for r in records:
        r["thread"] = sorted({x for rin in r["rin"] for x in by_rin.get(rin, []) if x != r["id"]})

    records.sort(key=lambda r: (r["date"], r["id"]), reverse=True)
    context.sort(key=lambda c: c["date"])
    return records, context


def write_outputs(records, context):
    os.makedirs(OUT_DIR, exist_ok=True)
    out = {
        "generated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d"),
        "criteria": CRITERIA,
        "topics": [t[0] for t in TOPICS] + [DEFAULT_TOPIC],
        "records": records,
        "context": context,
    }
    with open(os.path.join(OUT_DIR, "ai_regulations.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    cols = ["date", "stage", "form", "title", "agencies", "joint", "topics", "basis",
            "rin", "docket", "comments", "citation", "url", "id"]
    with open(os.path.join(OUT_DIR, "ai_regulations.csv"), "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(cols)
        for r in records:
            w.writerow([r["date"], r["stage"], r["form"], r["title"],
                        "; ".join(a["name"] for a in r["agencies"]), r["joint"],
                        "; ".join(r["topics"]), r["basis"], "; ".join(r["rin"]),
                        r["docket"] or "", r["comments"] if r["comments"] is not None else "",
                        r["citation"] or "", r["url"], r["id"]])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", help="Build from a saved dump instead of calling the API")
    ap.add_argument("--max-fulltext", type=int, default=2000,
                    help="Upper limit on new full-text downloads per run")
    args = ap.parse_args()

    cache = load_json(CACHE_PATH, {})
    if args.raw:
        dump = load_json(args.raw, None)
        docs = dump["docs"]
        agency_index = {int(k): v for k, v in dump["agencies"].items()}
        for k, v in dump.get("counts", {}).items():
            cache.setdefault(k, v)
    else:
        docs = fetch_candidates()
        agency_index = fetch_agency_index()
        todo = [d for n, d in docs.items()
                if d["type"] in ("Rule", "Proposed Rule")
                and cache.get(n, {}).get("v") != COUNT_VERSION
                and not (ai_in(d.get("title")) or ai_in(d.get("abstract")))]
        for d in todo[: args.max_fulltext]:
            if not d.get("raw_text_url"):
                continue
            try:
                text = http_get(d["raw_text_url"], as_json=False)
                cache[d["document_number"]] = {"n": count_mentions(text), "v": COUNT_VERSION}
            except Exception as e:  # keep going; retry next run
                print(f"full text failed for {d['document_number']}: {e}", file=sys.stderr)
            time.sleep(1.5)

    os.makedirs(os.path.dirname(CACHE_PATH), exist_ok=True)
    with open(CACHE_PATH, "w", encoding="utf-8") as f:
        json.dump(dict(sorted(cache.items())), f, indent=0)

    records, context = build(docs, cache, agency_index, load_overrides())
    write_outputs(records, context)
    stages = {}
    for r in records:
        stages[r["stage"]] = stages.get(r["stage"], 0) + 1
    print(f"{len(records)} records; {stages}; {len(context)} presidential documents")


if __name__ == "__main__":
    main()
