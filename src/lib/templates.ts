import type {
  Language,
  LeadAnalysis,
  MessageChannel,
  MessageContent,
  OfferContent,
  ResponseType,
  Tone,
} from './types';
import { scoreBandLabel, scoreLead } from './scoring';

/**
 * Rule-based draft generators. They are used only when the AI provider is not
 * configured or unavailable. They never invent facts: every sentence is built
 * from the stored prospect fields and the user's own service and price inputs.
 */

export interface LeadLike {
  business_name: string;
  category?: string | null;
  city?: string | null;
  country?: string | null;
  website?: string | null;
  email?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
  instagram_url?: string | null;
  facebook_url?: string | null;
  notes?: string | null;
  quality_score?: number | null;
  verification_status?: 'unverified' | 'partial' | 'verified' | null;
  source_url?: string | null;
}

export interface ServiceLike {
  name?: string | null;
  description?: string | null;
}

function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => vars[key] ?? '');
}

function greeting(language: Language, tone: Tone, businessName: string): string {
  if (language === 'fr') {
    if (tone === 'formal') return `Bonjour,`;
    if (tone === 'friendly') return `Bonjour à l’équipe de ${businessName},`;
    return `Bonjour,`;
  }
  if (language === 'ar') {
    return `مرحباً بفريق ${businessName}،`;
  }
  if (tone === 'friendly') return `Hello ${businessName} team,`;
  if (tone === 'formal') return `Dear ${businessName} team,`;
  return `Hello,`;
}

function signOff(language: Language, tone: Tone): string {
  if (language === 'fr') {
    return tone === 'formal' ? 'Cordialement,' : tone === 'friendly' ? 'Bien à vous,' : 'Cordialement,';
  }
  if (language === 'ar') return 'مع خالص التقدير،';
  if (tone === 'formal') return 'Yours sincerely,';
  if (tone === 'friendly') return 'Warm regards,';
  return 'Best regards,';
}

function formatPrice(price: number | null | undefined, currency: string): string {
  if (price === null || price === undefined || !Number.isFinite(price)) return '';
  const formatted = price.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return `${formatted} ${currency}`;
}

export function ruleBasedAnalysis(lead: LeadLike, service?: ServiceLike | null): LeadAnalysis {
  const name = lead.business_name || 'This business';
  const category = (lead.category || '').trim();
  const location = [lead.city, lead.country].filter(Boolean).join(', ');
  const scoreResult = scoreLead(lead, service);
  const signals: string[] = [];
  if (lead.website) signals.push(`Public website: ${lead.website}`);
  if (lead.email) signals.push(`Public email: ${lead.email}`);
  if (lead.phone) signals.push(`Public phone: ${lead.phone}`);
  if (lead.whatsapp) signals.push(`Public WhatsApp: ${lead.whatsapp}`);
  if (lead.instagram_url) signals.push(`Instagram profile: ${lead.instagram_url}`);
  if (lead.facebook_url) signals.push(`Facebook page: ${lead.facebook_url}`);
  if (lead.source_url) signals.push(`Source: ${lead.source_url}`);

  const missing: string[] = [];
  if (!lead.website) missing.push('Public website');
  if (!lead.email) missing.push('Public email address');
  if (!lead.phone && !lead.whatsapp) missing.push('Phone or WhatsApp number');
  if (!category) missing.push('Business category');
  if (!location) missing.push('City and country');
  if (!(lead.notes ?? '').trim()) missing.push('Notes from a manual check of the public profile');

  const categoryText = category || 'local business';
  const serviceName = service?.name || 'the offered service';

  const summaries: Record<Language, string> = {
    en: `${name} is recorded as a ${categoryText}${location ? ` in ${location}` : ''}. ${signals.length > 0 ? 'Some public contact details are available.' : 'No public contact details are recorded yet.'}`,
    fr: `${name} est enregistré comme ${categoryText}${location ? ` à ${location}` : ''}. ${signals.length > 0 ? 'Certaines coordonnées publiques sont disponibles.' : 'Aucune coordonnée publique n’est encore enregistrée.'}`,
    ar: `${name} مسجّل كـ ${categoryText}${location ? ` في ${location}` : ''}. ${signals.length > 0 ? 'تتوفر بعض بيانات الاتصال العامة.' : 'لا توجد بيانات اتصال عامة مسجّلة بعد.'}`,
  };

  const needsByCategory: Record<string, string[]> = {
    restaurant: ['A menu that is easy to read on a phone', 'Simple tools to update dishes and prices', 'Less spending on printed menus'],
    cafe: ['A mobile menu that loads quickly on phone', 'Simple price updates without reprinting', 'A clear way to show specials'],
    bakery: ['A mobile list of products and prices', 'A quick way to update daily offers', 'Less spending on printed price lists'],
  };
  const catKey = categoryText.toLowerCase();
  let needs: string[] = [];
  for (const key of Object.keys(needsByCategory)) {
    if (catKey.includes(key)) needs = needsByCategory[key];
  }
  if (needs.length === 0) {
    needs = ['A clear online presentation of the offer', 'Simple updates of public information', 'Fewer manual steps for customers'];
  }

  const language: Language = 'en';
  return {
    summary: summaries[language],
    business_category: categoryText,
    observed_signals: signals,
    likely_needs: needs,
    fit_reason: `${serviceName} can support ${name} based on the recorded category and the public information available. This is an indication, not a confirmed need.`,
    suggested_offer: `Present ${serviceName} to ${name} with one clear outcome, the price you set, and a simple next step.`,
    missing_information: missing,
    estimated_quality: scoreResult.score,
    reasoning: `Rule-based assessment (AI not used). ${scoreBandLabel(scoreResult.band)}: ${scoreResult.factors.map((f) => `${f.label} ${f.points}/${f.max}`).join('; ')}.`,
    method: 'rules',
  };
}

export interface OfferInputs {
  lead: LeadLike;
  serviceName: string;
  serviceDescription: string;
  price: number | null;
  currency: string;
  language: Language;
  tone: Tone;
  customerNeeds: string;
}

export function ruleBasedOffer(inputs: OfferInputs): OfferContent {
  const { lead, serviceName, serviceDescription, price, currency, language, tone, customerNeeds } = inputs;
  const business = lead.business_name || 'your business';
  const cityText = lead.city ? ` in ${lead.city}` : '';
  const priceText = formatPrice(price, currency);
  const cat = (lead.category || '').toLowerCase();
  const isFood = ['restaurant', 'cafe', 'café', 'bakery', 'food', 'bar'].some((k) => cat.includes(k));
  const needs = customerNeeds.trim();

  if (language === 'fr') {
    return {
      title: `${serviceName} pour ${business}`,
      introduction: greeting('fr', tone, business) + ` Je vous présente une proposition pour ${business}${cityText}.`,
      problem: isFood
        ? 'Les cartes papier coûtent cher à réimprimer et sont difficiles à mettre à jour quand un plat ou un prix change. Les clients consultent aussi souvent le menu sur leur téléphone.'
        : 'Les informations publiques changent souvent et sont difficiles à tenir à jour pour les clients.',
      solution: `${serviceDescription || `${serviceName} vous aide à présenter votre offre de façon claire et à la mettre à jour facilement.`}`,
      benefits: isFood
        ? ['Menu lisible sur téléphone', 'Mise à jour simple des plats et des prix', 'Moins de frais d’impression']
        : ['Présentation claire de votre offre', 'Mise à jour simple', 'Moins de travail manuel'],
      price_display: priceText ? `Prix proposé : ${priceText}` : 'Prix à confirmer',
      call_to_action: needs
        ? `Si cela correspond à votre besoin (${needs}), je serais ravi d’en discuter.`
        : 'Si cette proposition vous intéresse, je serais ravi d’en discuter.',
    };
  }

  if (language === 'ar') {
    const benefits = isFood
      ? ['قائمة سهلة القراءة على الهاتف', 'تحديث بسيط للأطباق والأسعار', 'تقليل تكاليف الطباعة']
      : ['عرض واضح لخدماتك', 'تحديث بسيط للمعلومات', 'تقليل العمل اليدوي'];
    return {
      title: `${serviceName} لـ ${business}`,
      introduction: greeting('ar', tone, business) + ` أقدّم لكم هذا العرض الخاص بـ ${business}${lead.city ? ` في ${lead.city}` : ''}.`,
      problem: isFood
        ? 'القوائم الورقية مكلفة عند إعادة الطباعة ويصعب تحديثها عند تغيير الأطباق أو الأسعار، كما يفضّل العملاء قراءة القائمة على هواتفهم.'
        : 'تتغير المعلومات العامة بسرعة ويصعب تحديثها للعملاء.',
      solution: serviceDescription || `${serviceName} يساعدكم على عرض خدماتكم بوضوح وتحديثها بسهولة.`,
      benefits,
      price_display: priceText ? `السعر المقترح: ${priceText}` : 'السعر قيد التأكيد',
      call_to_action: 'إذا كان هذا العرض مناسباً لكم، يسعدني مناقشته معكم.',
    };
  }

  return {
    title: `${serviceName} for ${business}`,
    introduction: greeting('en', tone, business) + ` I have prepared a proposal for ${business}${cityText}.`,
    problem: isFood
      ? 'Printed menus are costly to reprint and slow to update when a dish or price changes. Many guests also prefer to read the menu on their phone.'
      : 'Public information changes often and is hard for customers to keep up with.',
    solution: serviceDescription || `${serviceName} helps you present your offer clearly and keep it easy to update.`,
    benefits: isFood
      ? ['A menu that is easy to read on a phone', 'Simple updates for dishes and prices', 'Lower printing costs']
      : ['A clear presentation of your offer', 'Simple updates', 'Less manual work'],
    price_display: priceText ? `Proposed price: ${priceText}` : 'Price to be confirmed',
    call_to_action: needs
      ? `If this matches your need (${needs}), I would be glad to discuss it.`
      : 'If this proposal is useful for you, I would be glad to discuss it.',
  };
}

export interface MessageInputs {
  lead: LeadLike;
  serviceName: string;
  serviceDescription?: string;
  channel: MessageChannel;
  language: Language;
  tone: Tone;
  price?: number | null;
  currency?: string;
  offerTitle?: string;
}

export function ruleBasedMessage(inputs: MessageInputs): MessageContent {
  const { lead, serviceName, channel, language, tone } = inputs;
  const business = lead.business_name || 'your business';
  const hasWebsite = Boolean(lead.website);
  const cityText = lead.city ? (language === 'fr' ? ` à ${lead.city}` : language === 'ar' ? ` في ${lead.city}` : ` in ${lead.city}`) : '';
  const priceText = formatPrice(inputs.price, inputs.currency ?? 'EUR');
  const short = channel !== 'email' || tone === 'direct';

  if (language === 'fr') {
    const body = short
      ? fill(
          `Bonjour, j’ai vu la fiche publique de {business}{city}. Je propose {service} : un menu clair à consulter sur téléphone et facile à mettre à jour. {price} Seriez-vous ouvert à un échange rapide ?`,
          { business, city: cityText, service: serviceName, price: priceText ? `Prix indiqué : ${priceText}.` : '' },
        )
      : `${greeting('fr', tone, business)}\n\nJe me permets de vous contacter au sujet de ${business}${cityText}${hasWebsite ? ', dont j’ai consulté le site public' : ''}. Je propose ${serviceName}.\n\n${inputs.serviceDescription || ''}\n\n${priceText ? `Prix indiqué : ${priceText}.\n\n` : ''}Seriez-vous disponible pour un échange de quelques minutes cette semaine ?\n\n${signOff('fr', tone)}`;
    return { subject: `${serviceName} — ${business}`, body: body.replace(/\n{3,}/g, '\n\n').trim() };
  }

  if (language === 'ar') {
    const body = short
      ? `مرحباً، اطّلعت على الصفحة العامة لـ ${business}${cityText}. أقدّم خدمة ${serviceName}: قائمة واضحة تُقرأ على الهاتف ويسهل تحديثها.${priceText ? ` السعر المقترح: ${priceText}.` : ''} هل يناسبكم نقاش سريع؟`
      : `${greeting('ar', tone, business)}\n\nأتواصل معكم بخصوص ${business}${cityText}${hasWebsite ? ' بعد الاطلاع على موقعكم العام' : ''}. أقدّم خدمة ${serviceName}.\n\n${inputs.serviceDescription || ''}\n\n${priceText ? `السعر المقترح: ${priceText}.\n\n` : ''}هل لديكم وقت لمكالمة قصيرة هذا الأسبوع؟\n\n${signOff('ar', tone)}`;
    return { subject: `${serviceName} — ${business}`, body: body.replace(/\n{3,}/g, '\n\n').trim() };
  }

  const body = short
    ? fill(
        `Hello, I saw the public listing for {business}{city}. I offer {service}: a clear phone-friendly menu that is easy to update. {price} Would you be open to a short chat?`,
        { business, city: cityText, service: serviceName, price: priceText ? `Price: ${priceText}.` : '' },
      )
    : `${greeting('en', tone, business)}\n\nI am reaching out about ${business}${cityText}${hasWebsite ? ', whose public website I reviewed' : ''}. I offer ${serviceName}.\n\n${inputs.serviceDescription || ''}\n\n${priceText ? `Proposed price: ${priceText}.\n\n` : ''}Would you have a few minutes for a short call this week?\n\n${signOff('en', tone)}`;

  const subject = channel === 'email' ? `${serviceName} for ${business}` : '';
  return { subject, body: body.replace(/\n{3,}/g, '\n\n').trim() };
}

export function ruleBasedFollowUp(inputs: MessageInputs): MessageContent {
  const { lead, serviceName, channel, language, tone } = inputs;
  const business = lead.business_name || 'your business';
  if (language === 'fr') {
    return {
      subject: channel === 'email' ? `Suivi — ${serviceName} pour ${business}` : '',
      body: `Bonjour,\n\nJe reviens vers vous au sujet de ma proposition de ${serviceName} pour ${business}. Si le moment n’est pas opportun, dites-le-moi simplement. Sinon, je serais ravi de répondre à vos questions.\n\n${signOff('fr', tone)}`,
    };
  }
  if (language === 'ar') {
    return {
      subject: channel === 'email' ? `متابعة — ${serviceName} لـ ${business}` : '',
      body: `مرحباً،\n\nأعود إليكم بخصوص عرض ${serviceName} لـ ${business}. إن لم يكن الوقت مناسباً أخبروني بذلك، وإن كان لديكم أسئلة يسعدني الإجابة عنها.\n\n${signOff('ar', tone)}`,
    };
  }
  return {
    subject: channel === 'email' ? `Follow-up — ${serviceName} for ${business}` : '',
    body: `Hello,\n\nI am following up on my proposal for ${serviceName} for ${business}. If now is not a good time, just let me know. Otherwise, I would be happy to answer any questions.\n\n${signOff('en', tone)}`,
  };
}

export function ruleBasedReply(inputs: {
  lead: LeadLike;
  responseType: ResponseType;
  responseContent?: string;
  serviceName: string;
  language: Language;
  tone: Tone;
}): string {
  const { lead, responseType, language, tone, serviceName } = inputs;
  const business = lead.business_name || 'your business';
  if (language === 'fr') {
    if (responseType === 'meeting_request') return `Bonjour,\n\nMerci pour votre message. Je suis disponible pour un échange au sujet de ${serviceName} pour ${business}. Merci de me proposer deux créneaux qui vous conviennent.\n\n${signOff('fr', tone)}`;
    if (responseType === 'purchase_interest') return `Bonjour,\n\nMerci pour votre intérêt pour ${serviceName}. Je vous envoie les prochaines étapes et je reste disponible pour vos questions.\n\n${signOff('fr', tone)}`;
    if (responseType === 'more_info') return `Bonjour,\n\nMerci pour votre question. Voici des informations complémentaires sur ${serviceName}. Dites-moi si vous souhaitez un exemple concret.\n\n${signOff('fr', tone)}`;
    if (responseType === 'negative') return `Bonjour,\n\nMerci pour votre réponse. Je comprends et je ne vous relancerai plus. Bonne continuation à ${business}.\n\n${signOff('fr', tone)}`;
    return `Bonjour,\n\nMerci pour votre message concernant ${serviceName}. Je reste disponible si vous souhaitez en discuter.\n\n${signOff('fr', tone)}`;
  }
  if (language === 'ar') {
    if (responseType === 'meeting_request') return `مرحباً،\n\nشكراً لرسالتكم. يسعدني ترتيب اجتماع بخصوص ${serviceName} لـ ${business}. شاركوني الوقت المناسب لكم.\n\n${signOff('ar', tone)}`;
    if (responseType === 'purchase_interest') return `مرحباً،\n\nشكراً لاهتمامكم بخدمة ${serviceName}. سأشارككم الخطوات التالية وأبقى متاحاً لأي سؤال.\n\n${signOff('ar', tone)}`;
    if (responseType === 'more_info') return `مرحباً،\n\nشكراً على سؤالكم. إليكم معلومات إضافية عن ${serviceName}. أخبروني إن أردتم مثالاً عملياً.\n\n${signOff('ar', tone)}`;
    if (responseType === 'negative') return `مرحباً،\n\nشكراً على ردكم. أتفهم ذلك ولن أتواصل معكم مرة أخرى. بالتوفيق لـ ${business}.\n\n${signOff('ar', tone)}`;
    return `مرحباً،\n\nشكراً على رسالتكم بخصوص ${serviceName}. أبقى متاحاً إن رغبتم في الحديث.\n\n${signOff('ar', tone)}`;
  }
  if (responseType === 'meeting_request') return `Hello,\n\nThank you for your message. I would be glad to arrange a short call about ${serviceName} for ${business}. Please share two times that suit you.\n\n${signOff('en', tone)}`;
  if (responseType === 'purchase_interest') return `Hello,\n\nThank you for your interest in ${serviceName}. I will share the next steps and remain available for any questions.\n\n${signOff('en', tone)}`;
  if (responseType === 'more_info') return `Hello,\n\nThank you for your question. Here is some more information about ${serviceName}. Let me know if you would like a concrete example.\n\n${signOff('en', tone)}`;
  if (responseType === 'negative') return `Hello,\n\nThank you for your reply. I understand and will not follow up again. Best wishes to ${business}.\n\n${signOff('en', tone)}`;
  return `Hello,\n\nThank you for your message about ${serviceName}. I am happy to help if you would like to discuss it.\n\n${signOff('en', tone)}`;
}
