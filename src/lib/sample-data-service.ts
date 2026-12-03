/**
 * Sample Data Service
 * Generates sample listings, leads, testimonials, links, and other boilerplate data.
 *
 * US-109: this ran on signup and is no longer called from there. It inserted 4
 * listings against a free limit of 3 — so the agent's first REAL listing was
 * refused with "Upgrade required" — and 4 testimonials with is_published: true,
 * putting fabricated five-star reviews on a real licensed agent's public page
 * under their name.
 *
 * Every row it writes now carries is_sample = true, which
 * check_subscription_limit excludes from plan limits and deleteSampleData
 * matches on. Sample testimonials are never published; the database refuses it
 * (testimonials_sample_not_published) as well as the code.
 *
 * The only entry point is the admin SampleDataManager, which can also remove
 * what it generated.
 * for new users to visualize their profile page
 */

import { supabase } from '@/integrations/supabase/client';
import { logger } from '@/lib/logger';
import { encryptPIIBatch } from '@/lib/pii';

export interface SampleDataOptions {
  skipDuplicateCheck?: boolean;
  includeListings?: boolean;
  includeLeads?: boolean;
  includeTestimonials?: boolean;
  includeLinks?: boolean;
}

interface SampleDataCounts {
  existingListings: number;
  existingLeads: number;
  existingTestimonials: number;
  existingLinks: number;
  addedListings: number;
  addedLeads: number;
  addedTestimonials: number;
  addedLinks: number;
}

/**
 * Check if user already has sample data
 */
export async function checkExistingData(userId: string): Promise<{
  hasListings: boolean;
  hasLeads: boolean;
  hasTestimonials: boolean;
  hasLinks: boolean;
  counts: {
    listings: number;
    leads: number;
    testimonials: number;
    links: number;
  };
}> {
  logger.info('Checking existing data for user', { userId });

  try {
    const [listingsResult, leadsResult, testimonialsResult, linksResult] = await Promise.all([
      supabase.from('listings').select('id', { count: 'exact', head: true }).eq('user_id', userId),
      supabase.from('leads').select('id', { count: 'exact', head: true }).eq('user_id', userId),
      supabase
        .from('testimonials')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId),
      supabase.from('links').select('id', { count: 'exact', head: true }).eq('user_id', userId),
    ]);

    // Log any errors from the queries
    if (listingsResult.error)
      logger.error('Error checking listings', { error: listingsResult.error });
    if (leadsResult.error) logger.error('Error checking leads', { error: leadsResult.error });
    if (testimonialsResult.error)
      logger.error('Error checking testimonials', { error: testimonialsResult.error });
    if (linksResult.error) logger.error('Error checking links', { error: linksResult.error });

    const counts = {
      listings: listingsResult.count || 0,
      leads: leadsResult.count || 0,
      testimonials: testimonialsResult.count || 0,
      links: linksResult.count || 0,
    };

    logger.info('Existing data counts retrieved', { userId, counts });

    return {
      hasListings: counts.listings > 0,
      hasLeads: counts.leads > 0,
      hasTestimonials: counts.testimonials > 0,
      hasLinks: counts.links > 0,
      counts,
    };
  } catch (error) {
    logger.error('Error in checkExistingData', { userId, error });
    throw error;
  }
}

/**
 * Generate sample listings
 */
async function generateSampleListings(userId: string): Promise<number> {
  logger.info('Generating sample listings', { userId });

  // bedrooms / bathrooms / square_feet only. beds, baths and sqft are
  // GENERATED from them (20260902000007), and naming them here made Postgres
  // refuse the whole insert, so "Load sample data" never loaded a listing
  // (US-247; src/schema-references.test.ts now catches it).
  const sampleListings = [
    {
      user_id: userId,
      address: '123 Sunset Boulevard',
      city: 'Los Angeles, CA 90001',
      price: '1250000',
      bedrooms: 4,
      bathrooms: 4,
      square_feet: 3200,
      lot_size_acres: 0.25,
      property_type: 'Single Family Home',
      description:
        'Stunning modern home with breathtaking city views! This beautifully renovated property features an open floor plan, gourmet kitchen with premium appliances, and a luxurious master suite. The backyard oasis includes a sparkling pool and spa, perfect for entertaining.',
      status: 'active',
      is_featured: true,
      sort_order: 1,
      photos: [
        'https://images.unsplash.com/photo-1600585154340-be6161a56a0c?w=800',
        'https://images.unsplash.com/photo-1600566753190-17f0baa2a6c3?w=800',
        'https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?w=800',
      ],
    },
    {
      user_id: userId,
      address: '456 Oakwood Drive',
      city: 'San Francisco, CA 94102',
      price: '2850000',
      bedrooms: 5,
      bathrooms: 4,
      square_feet: 4500,
      lot_size_acres: 0.5,
      property_type: 'Single Family Home',
      description:
        'Elegant Victorian masterpiece in the heart of the city! Fully restored with modern amenities while maintaining original charm. High ceilings, hardwood floors, and designer finishes throughout. Private garden and garage.',
      status: 'active',
      is_featured: true,
      sort_order: 2,
      photos: [
        'https://images.unsplash.com/photo-1564013799919-ab600027ffc6?w=800',
        'https://images.unsplash.com/photo-1600047509807-ba8f99d2cdde?w=800',
      ],
    },
    {
      user_id: userId,
      address: '789 Maple Avenue',
      city: 'San Diego, CA 92101',
      price: '875000',
      bedrooms: 3,
      bathrooms: 3,
      square_feet: 2400,
      lot_size_acres: 0.15,
      property_type: 'Townhouse',
      description:
        'Contemporary townhouse with coastal living at its finest! Walking distance to the beach, featuring an open concept design, rooftop deck with ocean views, and attached two-car garage. Move-in ready!',
      status: 'pending',
      is_featured: false,
      sort_order: 3,
      photos: ['https://images.unsplash.com/photo-1600596542815-ffad4c1539a9?w=800'],
    },
    {
      user_id: userId,
      address: '321 Palm Street',
      city: 'Santa Monica, CA 90401',
      price: '1450000',
      bedrooms: 3,
      bathrooms: 2,
      square_feet: 2100,
      property_type: 'Condo',
      description:
        'Sold in record time! Luxury beachfront condo with panoramic ocean views. Recently updated with top-of-the-line finishes, this unit offered the perfect blend of comfort and coastal elegance.',
      status: 'sold',
      sold_date: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0], // 30 days ago
      is_featured: false,
      sort_order: 4,
      photos: [
        'https://images.unsplash.com/photo-1600607687644-c7171b42498b?w=800',
        'https://images.unsplash.com/photo-1600047509358-9dc75507daeb?w=800',
      ],
    },
  ];

  try {
    const { data, error } = await supabase
      .from('listings')
      .insert(sampleListings.map((l) => ({ ...l, is_sample: true })))
      .select();

    if (error) {
      logger.error('Error creating sample listings', {
        userId,
        error: error.message,
        details: error.details,
        hint: error.hint,
        code: error.code,
      });
      throw new Error(`Failed to create listings: ${error.message} - ${error.details || ''}`);
    }

    logger.info('Sample listings created', { userId, count: data?.length || 0 });
    return data?.length || 0;
  } catch (error: any) {
    logger.error('Exception in generateSampleListings', {
      userId,
      message: error?.message,
      stack: error?.stack,
    });
    throw error;
  }
}

/**
 * Generate sample leads
 */
async function generateSampleLeads(userId: string): Promise<number> {
  logger.info('Generating sample leads', { userId });
  const sampleLeads = [
    {
      user_id: userId,
      name: 'Sarah Johnson',
      email: 'sarah.johnson@example.com',
      phone: '(555) 123-4567',
      message:
        "Hi! I'm interested in learning more about properties in the area. I'm a first-time home buyer looking for a 3-bedroom home under $800k. Would love to discuss options!",
      lead_type: 'buyer',
      status: 'new',
      source: 'instagram',
    },
    {
      user_id: userId,
      name: 'Michael Chen',
      email: 'michael.chen@example.com',
      phone: '(555) 234-5678',
      message:
        "I'm thinking about selling my home and would like to get a market valuation. The property is a 4-bedroom single-family home in excellent condition.",
      lead_type: 'seller',
      status: 'contacted',
      source: 'google',
    },
    {
      user_id: userId,
      name: 'Emily Rodriguez',
      email: 'emily.r@example.com',
      phone: '(555) 345-6789',
      message:
        'Can you provide a free home valuation for my property at 456 Oak Ave? Looking to understand current market value.',
      lead_type: 'valuation',
      status: 'qualified',
      source: 'facebook',
    },
    {
      user_id: userId,
      name: 'David Kim',
      email: 'david.kim@example.com',
      phone: '(555) 456-7890',
      message:
        "I saw your listing for the property on Sunset Boulevard. Is it still available? I'd love to schedule a viewing this week if possible.",
      lead_type: 'buyer',
      status: 'qualified',
      source: 'website',
    },
    {
      user_id: userId,
      name: 'Jennifer Martinez',
      email: 'jennifer.m@example.com',
      phone: '(555) 567-8901',
      message:
        'Just wanted to say thank you for all your help! The closing went smoothly and we love our new home.',
      lead_type: 'contact',
      status: 'closed',
      source: 'referral',
    },
  ];

  try {
    // The plaintext email/phone columns are gone (US-086), so the sample rows
    // go through the same encryption every real capture does. Batched into one
    // pii-crypto call rather than two per lead.
    // US-705: ids chosen here so each value is sealed for its own row.
    const ids = sampleLeads.map(() => crypto.randomUUID());
    const [encryptedEmails, encryptedPhones] = await Promise.all([
      encryptPIIBatch(
        sampleLeads.map((lead) => lead.email ?? null),
        ids.map((rowId) => ({ field: 'leads.encrypted_email' as const, rowId }))
      ),
      encryptPIIBatch(
        sampleLeads.map((lead) => lead.phone ?? null),
        ids.map((rowId) => ({ field: 'leads.encrypted_phone' as const, rowId }))
      ),
    ]);

    const encryptedLeads = sampleLeads.map(({ email: _email, phone: _phone, ...rest }, i) => ({
      ...rest,
      id: ids[i],
      encrypted_email: encryptedEmails[i],
      encrypted_phone: encryptedPhones[i],
    }));

    const { data, error } = await supabase
      .from('leads')
      .insert(encryptedLeads.map((l) => ({ ...l, is_sample: true })))
      // Only the count is used. A bare .select() asks for `*`, which includes
      // the ciphertext columns the browser cannot read (US-254).
      .select('id');

    if (error) {
      logger.error('Error creating sample leads', {
        userId,
        error: error.message,
        details: error.details,
        hint: error.hint,
        code: error.code,
      });
      throw new Error(`Failed to create leads: ${error.message} - ${error.details || ''}`);
    }

    logger.info('Sample leads created', { userId, count: data?.length || 0 });
    return data?.length || 0;
  } catch (error: any) {
    logger.error('Exception in generateSampleLeads', {
      userId,
      message: error?.message,
      stack: error?.stack,
    });
    throw error;
  }
}

/**
 * Generate sample testimonials
 */
async function generateSampleTestimonials(userId: string): Promise<number> {
  logger.info('Generating sample testimonials', { userId });
  const sampleTestimonials = [
    {
      user_id: userId,
      client_name: 'Robert & Lisa Thompson',
      rating: 5,
      review:
        'Working with this agent was an absolute pleasure! They guided us through every step of buying our first home with patience and expertise. Their knowledge of the market and negotiation skills helped us get our dream home at a great price. Highly recommend!',
      transaction_type: 'buyer',
      property_type: 'Single Family Home',
      date: new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
      is_featured: true,
      is_published: false,
      sort_order: 1,
    },
    {
      user_id: userId,
      client_name: 'Amanda Foster',
      rating: 5,
      review:
        "Best real estate agent I've ever worked with! Sold my home in just 3 days for over asking price. The marketing was top-notch and the communication was excellent throughout the entire process. Will definitely use again for my next transaction!",
      transaction_type: 'seller',
      property_type: 'Condo',
      date: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
      is_featured: true,
      is_published: false,
      sort_order: 2,
    },
    {
      user_id: userId,
      client_name: 'James Wilson',
      rating: 5,
      review:
        'Outstanding service from start to finish. Very knowledgeable about the local market and always available to answer questions. Made the selling process stress-free and got us a great deal. Thank you!',
      transaction_type: 'seller',
      property_type: 'Townhouse',
      date: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
      is_featured: false,
      is_published: false,
      sort_order: 3,
    },
    {
      user_id: userId,
      client_name: 'Maria & Carlos Garcia',
      rating: 5,
      review:
        "We can't thank our agent enough for helping us find the perfect family home! They listened to our needs, showed us great properties, and were always professional. Their expertise made all the difference. Highly recommended!",
      transaction_type: 'buyer',
      property_type: 'Single Family Home',
      date: new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
      is_featured: false,
      is_published: false,
      sort_order: 4,
    },
  ];

  try {
    const { data, error } = await supabase
      .from('testimonials')
      .insert(sampleTestimonials.map((t) => ({ ...t, is_sample: true })))
      .select();

    if (error) {
      logger.error('Error creating sample testimonials', {
        userId,
        error: error.message,
        details: error.details,
        hint: error.hint,
        code: error.code,
      });
      throw new Error(`Failed to create testimonials: ${error.message} - ${error.details || ''}`);
    }

    logger.info('Sample testimonials created', { userId, count: data?.length || 0 });
    return data?.length || 0;
  } catch (error: any) {
    logger.error('Exception in generateSampleTestimonials', {
      userId,
      message: error?.message,
      stack: error?.stack,
    });
    throw error;
  }
}

/**
 * Generate sample custom links
 */
async function generateSampleLinks(userId: string): Promise<number> {
  logger.info('Generating sample links', { userId });
  const sampleLinks = [
    {
      user_id: userId,
      title: 'Schedule a Consultation',
      url: 'https://calendly.com/your-name',
      icon: 'calendar',
      position: 1,
      is_active: true,
      click_count: 0,
    },
    {
      user_id: userId,
      title: 'Free Home Valuation',
      url: '/leads?type=valuation',
      icon: 'home',
      position: 2,
      is_active: true,
      click_count: 0,
    },
    {
      user_id: userId,
      title: 'Browse All Listings',
      url: '/listings',
      icon: 'search',
      position: 3,
      is_active: true,
      click_count: 0,
    },
    {
      user_id: userId,
      title: 'Buyer Resources',
      url: 'https://your-website.com/buyers',
      icon: 'book-open',
      position: 4,
      is_active: true,
      click_count: 0,
    },
    {
      user_id: userId,
      title: 'Seller Guide',
      url: 'https://your-website.com/sellers',
      icon: 'file-text',
      position: 5,
      is_active: true,
      click_count: 0,
    },
    {
      user_id: userId,
      title: 'Contact Me',
      url: '/contact',
      icon: 'mail',
      position: 6,
      is_active: true,
      click_count: 0,
    },
  ];

  try {
    const { data, error } = await supabase
      .from('links')
      .insert(sampleLinks.map((l) => ({ ...l, is_sample: true })))
      .select();

    if (error) {
      logger.error('Error creating sample links', {
        userId,
        error: error.message,
        details: error.details,
        hint: error.hint,
        code: error.code,
      });
      throw new Error(`Failed to create links: ${error.message} - ${error.details || ''}`);
    }

    logger.info('Sample links created', { userId, count: data?.length || 0 });
    return data?.length || 0;
  } catch (error: any) {
    logger.error('Exception in generateSampleLinks', {
      userId,
      message: error?.message,
      stack: error?.stack,
    });
    throw error;
  }
}

/**
 * Generate all sample data for a user
 */
export async function generateSampleData(
  userId: string,
  options: SampleDataOptions = {}
): Promise<SampleDataCounts> {
  logger.info('Starting generateSampleData', { userId, options });

  const {
    skipDuplicateCheck = false,
    includeListings = true,
    includeLeads = true,
    includeTestimonials = true,
    includeLinks = true,
  } = options;

  const counts: SampleDataCounts = {
    existingListings: 0,
    existingLeads: 0,
    existingTestimonials: 0,
    existingLinks: 0,
    addedListings: 0,
    addedLeads: 0,
    addedTestimonials: 0,
    addedLinks: 0,
  };

  try {
    // Check for existing data unless skip is specified
    if (!skipDuplicateCheck) {
      const existingData = await checkExistingData(userId);
      counts.existingListings = existingData.counts.listings;
      counts.existingLeads = existingData.counts.leads;
      counts.existingTestimonials = existingData.counts.testimonials;
      counts.existingLinks = existingData.counts.links;

      // Skip categories that already have data
      if (existingData.hasListings && includeListings) {
        logger.info('User already has listings, skipping');
      }
      if (existingData.hasLeads && includeLeads) {
        logger.info('User already has leads, skipping');
      }
      if (existingData.hasTestimonials && includeTestimonials) {
        logger.info('User already has testimonials, skipping');
      }
      if (existingData.hasLinks && includeLinks) {
        logger.info('User already has links, skipping');
      }

      // Generate sample data only for categories without existing data
      // Try each category independently so one failure doesn't stop others
      if (!existingData.hasListings && includeListings) {
        try {
          counts.addedListings = await generateSampleListings(userId);
        } catch (error: any) {
          logger.error('Failed to generate listings, continuing with other types', {
            userId,
            error: error.message,
          });
        }
      }
      if (!existingData.hasLeads && includeLeads) {
        try {
          counts.addedLeads = await generateSampleLeads(userId);
        } catch (error: any) {
          logger.error('Failed to generate leads, continuing with other types', {
            userId,
            error: error.message,
          });
        }
      }
      if (!existingData.hasTestimonials && includeTestimonials) {
        try {
          counts.addedTestimonials = await generateSampleTestimonials(userId);
        } catch (error: any) {
          logger.error('Failed to generate testimonials, continuing with other types', {
            userId,
            error: error.message,
          });
        }
      }
      if (!existingData.hasLinks && includeLinks) {
        try {
          counts.addedLinks = await generateSampleLinks(userId);
        } catch (error: any) {
          logger.error('Failed to generate links, continuing with other types', {
            userId,
            error: error.message,
          });
        }
      }
    } else {
      logger.info('Skipping duplicate check, generating all requested data');

      // Skip duplicate check - generate all requested data
      // Try each category independently so one failure doesn't stop others
      if (includeListings) {
        try {
          counts.addedListings = await generateSampleListings(userId);
        } catch (error: any) {
          logger.error('Failed to generate listings, continuing with other types', {
            userId,
            error: error.message,
          });
        }
      }
      if (includeLeads) {
        try {
          counts.addedLeads = await generateSampleLeads(userId);
        } catch (error: any) {
          logger.error('Failed to generate leads, continuing with other types', {
            userId,
            error: error.message,
          });
        }
      }
      if (includeTestimonials) {
        try {
          counts.addedTestimonials = await generateSampleTestimonials(userId);
        } catch (error: any) {
          logger.error('Failed to generate testimonials, continuing with other types', {
            userId,
            error: error.message,
          });
        }
      }
      if (includeLinks) {
        try {
          counts.addedLinks = await generateSampleLinks(userId);
        } catch (error: any) {
          logger.error('Failed to generate links, continuing with other types', {
            userId,
            error: error.message,
          });
        }
      }
    }

    logger.info('Sample data generation completed', { userId, counts });
    return counts;
  } catch (error: any) {
    logger.error('Error in generateSampleData', {
      userId,
      message: error?.message,
      stack: error?.stack,
    });
    throw error;
  }
}

/**
 * Delete all sample data for a user (useful for testing or cleanup)
 */
/** What deleteSampleData removed, per table. */
export interface DeletedSampleCounts {
  listings: number;
  leads: number;
  testimonials: number;
  links: number;
}

/**
 * Removes the demo content, and ONLY the demo content.
 *
 * This used to delete every listing, lead, testimonial and link belonging to
 * the user — real ones included. It had no caller, which is the only reason it
 * never destroyed an agent's data; wiring it to a button as it stood would
 * have. It matches on is_sample now (US-109).
 *
 * Returns what it removed, so the admin UI can report it rather than claiming
 * success blindly.
 */
export async function deleteSampleData(userId: string): Promise<DeletedSampleCounts> {
  const tables = ['listings', 'leads', 'testimonials', 'links'] as const;

  const results = await Promise.all(
    tables.map(async (table) => {
      const { data, error } = await supabase
        .from(table)
        .delete()
        .eq('user_id', userId)
        .eq('is_sample', true)
        .select('id');
      if (error) {
        logger.error(`Failed to delete sample ${table}`, { error });
        throw error;
      }
      return data?.length ?? 0;
    })
  );

  const counts: DeletedSampleCounts = {
    listings: results[0],
    leads: results[1],
    testimonials: results[2],
    links: results[3],
  };
  logger.info('Deleted sample data', { userId, ...counts });
  return counts;
}
