# Proposed redirects (not wired)

26 old addresses, each going straight to its final address. Nothing here is in `public/_redirects`.

**Do these in order.** Publish the four guides first and confirm each opens. Only then add these lines to `public/_redirects`, above the app fallback rules, and set the 26 old rows to draft (never delete them). The build stops if a target page does not exist or if one redirect leads to another.

The list comes from Search Console, which only shows posts that appeared in search. Before you start, compare it with `select slug from articles where status = 'published'` and place anything missing.

```
# to how-real-estate-agents-use-link-in-bio-to-generate-more-leads-in-2024
/blog/how-agents-get-leads-from-social-bio-links-the-complete-guide-to-converting-followers-into-clients  /blog/how-real-estate-agents-use-link-in-bio-to-generate-more-leads-in-2024  301
/blog/how-agents-send-links-online-the-complete-guide-to-converting-social-media-traffic-into-real-estate-leads  /blog/how-real-estate-agents-use-link-in-bio-to-generate-more-leads-in-2024  301
/blog/the-complete-agent-link-hub-guide-turn-social-followers-into-qualified-real-estate-leads  /blog/how-real-estate-agents-use-link-in-bio-to-generate-more-leads-in-2024  301
/blog/agent-core-link-setup-the-essential-guide-for-modern-real-estate-agents  /blog/how-real-estate-agents-use-link-in-bio-to-generate-more-leads-in-2024  301
/blog/link-hub-for-top-agents-the-secret-weapon-high-performing-realtors-use-to-convert-social-media-traffic  /blog/how-real-estate-agents-use-link-in-bio-to-generate-more-leads-in-2024  301
/blog/agent-click-page-tips-converting-social-followers-into-real-estate-leads-in-2024  /blog/how-real-estate-agents-use-link-in-bio-to-generate-more-leads-in-2024  301
/blog/link-in-bio-tool-for-real-estate-agents-turn-social-followers-into-real-clients  /blog/how-real-estate-agents-use-link-in-bio-to-generate-more-leads-in-2024  301
/blog/link-in-bio-tool-for-realtors-turn-social-media-followers-into-qualified-leads  /blog/how-real-estate-agents-use-link-in-bio-to-generate-more-leads-in-2024  301

# to what-to-put-on-your-real-estate-link-in-bio
/blog/the-ultimate-guide-to-link-ideas-for-real-estate-pages-that-actually-convert-leads  /blog/what-to-put-on-your-real-estate-link-in-bio  301
/blog/agent-page-link-ideas-50-ways-to-convert-social-followers-into-real-estate-leads  /blog/what-to-put-on-your-real-estate-link-in-bio  301
/blog/instagram-link-ideas-for-realtors-turn-your-bio-link-into-a-lead-generation-machine  /blog/what-to-put-on-your-real-estate-link-in-bio  301
/blog/home-sales-link-ideas-smart-strategies-to-convert-social-followers-into-qualified-leads  /blog/what-to-put-on-your-real-estate-link-in-bio  301
/blog/best-contact-link-buttons-for-real-estate-agents-convert-more-social-followers-into-qualified-leads  /blog/what-to-put-on-your-real-estate-link-in-bio  301
/blog/agent-call-link-layout-how-top-real-estate-agents-convert-social-traffic-into-qualified-leads  /blog/what-to-put-on-your-real-estate-link-in-bio  301
/blog/agent-qr-code-setup-ideas-turn-print-materials-into-lead-generation-machines  /blog/what-to-put-on-your-real-estate-link-in-bio  301

# to linking-listings-tours-and-open-houses
/blog/the-smart-agent-s-guide-to-creating-a-link-for-home-tours-that-actually-converts  /blog/linking-listings-tours-and-open-houses  301
/blog/how-to-link-your-active-listings-the-mobile-first-strategy-every-agent-needs  /blog/linking-listings-tours-and-open-houses  301
/blog/link-hub-for-listings-the-missing-piece-in-your-real-estate-marketing-strategy  /blog/linking-listings-tours-and-open-houses  301
/blog/home-ads-link-hub-the-mobile-command-center-every-real-estate-agent-needs-in-2024  /blog/linking-listings-tours-and-open-houses  301
/blog/home-selling-link-hub-the-secret-weapon-top-agents-use-to-convert-social-followers-into-qualified-seller-leads  /blog/linking-listings-tours-and-open-houses  301

# to link-in-bio-for-rental-and-leasing-agents
/blog/the-essential-link-for-rental-agents-converting-social-followers-into-qualified-tenants  /blog/link-in-bio-for-rental-and-leasing-agents  301
/blog/link-hub-for-leasing-agents-your-24-7-digital-business-card-that-actually-converts  /blog/link-in-bio-for-rental-and-leasing-agents  301
/blog/the-landlord-agent-link-page-your-secret-weapon-for-property-management-lead-generation  /blog/link-in-bio-for-rental-and-leasing-agents  301

# to your-real-estate-agent-profile-page
/blog/how-to-create-a-professional-real-estate-agent-portfolio-link-that-wins-clients  /blog/your-real-estate-agent-profile-page  301
/blog/professional-real-estate-agent-portfolio-link-your-gateway-to-finding-the-perfect-property-professional  /blog/your-real-estate-agent-profile-page  301
/blog/why-every-real-estate-agent-needs-an-online-resume-page-and-how-to-build-one-that-actually-converts  /blog/your-real-estate-agent-profile-page  301
```
