import { Actor } from 'apify';
import { CheerioCrawler } from 'crawlee';

await Actor.init();

const input = await Actor.getInput() ?? {};
const startUrls = input.startUrls?.length ? input.startUrls : [{ url: 'https://apify.com' }];
const maxPagesPerSite = Math.min(Math.max(Number(input.maxPagesPerSite) || 3, 1), 10);

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const PHONE_REGEX = /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?)?\d{3,4}[\s.-]?\d{3,4}/g;
const CONTACT_HINTS = ['contact', 'kontakt', 'about', 'o-nas', 'impressum', 'team', 'support', 'legal'];
const IGNORED_EMAIL_EXT = ['.png', '.jpg', '.jpeg', '.svg', '.webp', '.gif', '.css', '.js'];

const domainData = new Map();
const domainPagesVisited = new Map();

function normalizeDomain(urlStr) {
    try {
        return new URL(urlStr).hostname.replace(/^www\./, '').toLowerCase();
    } catch {
        return null;
    }
}

function getOrCreateRecord(domain, sourceUrl) {
    if (!domainData.has(domain)) {
        domainData.set(domain, {
            domain,
            sourceUrl,
            emails: new Set(),
            phones: new Set(),
            linkedin: new Set(),
            twitter: new Set(),
            facebook: new Set(),
            instagram: new Set(),
            pagesScanned: 0,
        });
    }
    return domainData.get(domain);
}

const crawler = new CheerioCrawler({
    maxRequestsPerCrawl: startUrls.length * maxPagesPerSite,
    requestHandlerTimeoutSecs: 30,
    async requestHandler({ request, $, enqueueLinks }) {
        const domain = normalizeDomain(request.loadedUrl || request.url);
        if (!domain) return;

        const visited = (domainPagesVisited.get(domain) || 0) + 1;
        domainPagesVisited.set(domain, visited);

        const record = getOrCreateRecord(domain, request.userData?.rootUrl || request.url);
        record.pagesScanned = visited;

        const bodyText = $('body').text() || '';
        const htmlText = $.html() || '';

        // Extract emails from mailto links and visible text
        $('a[href^="mailto:"]').each((_, el) => {
            const raw = ($(el).attr('href') || '').replace(/^mailto:/i, '').split('?')[0].trim().toLowerCase();
            if (raw && raw.includes('@') && !IGNORED_EMAIL_EXT.some((ext) => raw.endsWith(ext))) {
                record.emails.add(raw);
            }
        });

        const textEmails = bodyText.match(EMAIL_REGEX) || [];
        for (const email of textEmails) {
            const clean = email.toLowerCase();
            if (!IGNORED_EMAIL_EXT.some((ext) => clean.endsWith(ext)) && !clean.includes('example.com')) {
                record.emails.add(clean);
            }
        }

        // Extract phones from tel: links
        $('a[href^="tel:"]').each((_, el) => {
            const tel = ($(el).attr('href') || '').replace(/^tel:/i, '').trim();
            const digits = tel.replace(/\D/g, '');
            if (digits.length >= 7 && digits.length <= 15) {
                record.phones.add(tel);
            }
        });

        // Extract social profiles
        $('a[href]').each((_, el) => {
            const href = ($(el).attr('href') || '').trim();
            if (!href.startsWith('http')) return;
            const lower = href.toLowerCase();
            if (lower.includes('linkedin.com/company/') || lower.includes('linkedin.com/in/')) {
                record.linkedin.add(href.split('?')[0]);
            } else if (lower.includes('x.com/') || lower.includes('twitter.com/')) {
                if (!lower.includes('/share') && !lower.includes('/intent')) {
                    record.twitter.add(href.split('?')[0]);
                }
            } else if (lower.includes('facebook.com/')) {
                if (!lower.includes('/sharer')) record.facebook.add(href.split('?')[0]);
            } else if (lower.includes('instagram.com/')) {
                record.instagram.add(href.split('?')[0]);
            }
        });

        // Enqueue internal contact/about pages up to maxPagesPerSite
        if (visited < maxPagesPerSite) {
            await enqueueLinks({
                strategy: 'same-domain',
                transformRequestFunction(req) {
                    const currentCount = domainPagesVisited.get(domain) || 0;
                    if (currentCount >= maxPagesPerSite) return false;
                    const path = new URL(req.url).pathname.toLowerCase();
                    if (CONTACT_HINTS.some((hint) => path.includes(hint))) {
                        req.userData = { rootUrl: record.sourceUrl };
                        return req;
                    }
                    return false;
                },
            });
        }
    },
});

await crawler.run(startUrls);

for (const record of domainData.values()) {
    await Actor.pushData({
        domain: record.domain,
        sourceUrl: record.sourceUrl,
        emails: Array.from(record.emails),
        phones: Array.from(record.phones),
        linkedin: Array.from(record.linkedin),
        twitter: Array.from(record.twitter),
        facebook: Array.from(record.facebook),
        instagram: Array.from(record.instagram),
        pagesScanned: record.pagesScanned,
    });
}

await Actor.exit();
