import { faker } from "@faker-js/faker";
import type { FakerConfig } from "./types";

// ─── Faker field patterns & generators ──────────────────────────────────────

const STRING_FIELD_PATTERNS: Array<{ pattern: RegExp; generate: () => string }> = [
    // EN + NL + DE + FR + ES + IT
    { pattern: /^(full_?name|display_?name|person_?name|voornaam_?achternaam|nombre_?completo|nom_?complet|nome_?completo|vollst[aä]ndiger_?name)$/i, generate: () => faker.person.fullName() },
    { pattern: /^(first_?name|given_?name|voornaam|vorname|pr[eé]nom|nombre|nome)$/i,            generate: () => faker.person.firstName() },
    { pattern: /^(last_?name|surname|family_?name|achternaam|nachname|nom_?de_?famille|apellido|cognome)$/i, generate: () => faker.person.lastName() },
    { pattern: /^(prefix|title|salutation|aanhef|anrede|civilit[eé]|tratamiento|titolo)$/i,      generate: () => faker.person.prefix() },
    { pattern: /^(suffix)$/i,                                      generate: () => faker.person.suffix() },
    { pattern: /^(job_?title|function_?title|functie|berufsbezeichnung|titre_?du_?poste|puesto|qualifica)$/i, generate: () => faker.person.jobTitle() },
    { pattern: /e_?mail|correo/i,                                  generate: () => faker.internet.email() },
    { pattern: /phone|telefoon|mobile|mobiel|fax|telefon|t[eé]l[eé]phone|tel[eé]fono|cellulare|handy|portable|m[oó]vil/i, generate: () => faker.phone.number() },
    { pattern: /^(website|homepage|web|url|sitio_?web|site_?web|sito_?web|webseite)$/i, generate: () => faker.internet.url() },
    { pattern: /^(street|straat|street_?name|address_?line_?1|stra[sß]e|rue|calle|via)$/i, generate: () => faker.location.street() },
    { pattern: /^(house_?number|number|huisnummer|nr|hausnummer|num[eé]ro|n[uú]mero)$/i, generate: () => String(faker.number.int({ min: 1, max: 999 })) },
    { pattern: /^(city|stad|plaats|town|stadt|ort|ville|ciudad|citt[aà])$/i, generate: () => faker.location.city() },
    { pattern: /^(state|province|provincie|bundesland|r[eé]gion|provincia|regione)$/i, generate: () => faker.location.state() },
    { pattern: /^(country|land|pays|pa[ií]s|paese)$/i,            generate: () => faker.location.country() },
    { pattern: /^(country_?code|land_?code|code_?pays|c[oó]digo_?pa[ií]s|codice_?paese)$/i, generate: () => faker.location.countryCode() },
    { pattern: /zip|postal|postcode|postleitzahl|plz|code_?postal|c[oó]digo_?postal|codice_?postale|cap$/i, generate: () => faker.location.zipCode() },
    { pattern: /address|adres|adresse|direcci[oó]n|indirizzo/i,   generate: () => faker.location.streetAddress() },
    { pattern: /^(latitude|lat|breitengrad|latitud|latitudine)$/i, generate: () => String(faker.location.latitude()) },
    { pattern: /^(longitude|lng|lon|l[aä]ngengrad|longitud|longitudine)$/i, generate: () => String(faker.location.longitude()) },
    { pattern: /company|bedrijf|organi[sz]ation|unternehmen|firma|entreprise|soci[eé]t[eé]|empresa|azienda|societ[aà]/i, generate: () => faker.company.name() },
    { pattern: /department|afdeling|abteilung|d[eé]partement|departamento|dipartimento|reparto/i, generate: () => faker.commerce.department() },
    { pattern: /user_?name|login|benutzername|nom_?d_?utilisateur|nombre_?de_?usuario|nome_?utente/i, generate: () => faker.internet.username() },
    { pattern: /password|wachtwoord|passwort|kennwort|mot_?de_?passe|contrase[nñ]a|parola_?d_?ordine/i, generate: () => faker.internet.password({ length: 12 }) },
    { pattern: /avatar|profile_?image|photo|foto|profilbild/i,    generate: () => faker.image.avatar() },
    { pattern: /ip_?address|ip$/i,                                 generate: () => faker.internet.ip() },
    { pattern: /^(uuid|guid|external_?id|reference_?id)$/i,       generate: () => faker.string.uuid() },
    { pattern: /^(token|api_?key|secret)$/i,                      generate: () => faker.string.alphanumeric(32) },
    { pattern: /^(price|amount|bedrag|total|subtotal|preis|betrag|prix|montant|precio|importe|prezzo|importo)$/i, generate: () => faker.commerce.price() },
    { pattern: /product_?name|artikel|produktname|nom_?du_?produit|nombre_?del_?producto|nome_?del_?prodotto/i, generate: () => faker.commerce.productName() },
    { pattern: /^(iban)$/i,                                        generate: () => faker.finance.iban() },
    { pattern: /^(bic|swift)$/i,                                   generate: () => faker.finance.bic() },
    { pattern: /currency|w[aä]hrung|devise|moneda|valuta/i,        generate: () => faker.finance.currencyCode() },
    { pattern: /account_?number|rekening|kontonummer|num[eé]ro_?de_?compte|n[uú]mero_?de_?cuenta|numero_?di_?conto/i, generate: () => faker.finance.accountNumber() },
    { pattern: /^(description|omschrijving|summary|samenvatting|bio|about|beschreibung|zusammenfassung|r[eé]sum[eé]|descripci[oó]n|resumen|descrizione|riepilogo)$/i, generate: () => faker.lorem.sentence() },
    { pattern: /^(note|notes|opmerking|remark|comment|toelichting|anmerkung|bemerkung|kommentar|remarque|commentaire|nota|comentario|observaci[oó]n|annotazione|commento)$/i, generate: () => faker.lorem.sentences(2) },
    { pattern: /^(body|content|text|tekst|message|bericht|inhalt|nachricht|contenu|mensaje|contenido|contenuto|messaggio|testo)$/i, generate: () => faker.lorem.paragraph() },
    { pattern: /^(subject|onderwerp|headline|heading|titel|betreff|[uü]berschrift|objet|sujet|asunto|oggetto|titolo)$/i, generate: () => faker.lorem.sentence({ min: 3, max: 6 }) },
    { pattern: /^(label|tag|categor|etikett|[eé]tiquette|etiqueta|etichetta)/i, generate: () => faker.word.noun() },
    { pattern: /^(color|colour|kleur|farbe|couleur|colou?r|colore)$/i, generate: () => faker.color.human() },
    { pattern: /^(code|sku|barcode|article_?code|artikelcode|artikelnummer|c[oó]digo_?art[ií]culo|codice_?articolo)$/i, generate: () => faker.string.alphanumeric(8).toUpperCase() },
    { pattern: /file_?name|bestandsnaam|dateiname|nom_?du_?fichier|nombre_?del_?archivo|nome_?del_?file/i, generate: () => faker.system.fileName() },
    { pattern: /mime_?type|content_?type/i,                        generate: () => faker.system.mimeType() },
    { pattern: /file_?path|directory|dateipfad|verzeichnis|chemin|ruta|percorso/i, generate: () => faker.system.filePath() },
    { pattern: /extension|file_?ext/i,                             generate: () => faker.system.fileExt() },
];

function fakerStringForField(fieldName: string): string {
    for (const { pattern, generate } of STRING_FIELD_PATTERNS) {
        if (pattern.test(fieldName)) return generate();
    }
    if (/name/i.test(fieldName)) return faker.person.fullName();
    return `${fieldName}_${faker.string.alphanumeric(6)}`;
}

// ─── Date/time field patterns ───────────────────────────────────────────────

function offset(fn: "addYears" | "addDays" | "addHours", min: number, max: number): string {
    return `${fn}([%CurrentDateTime%], ${faker.number.int({ min, max })})`;
}

const DATETIME_FIELD_PATTERNS: Array<{ pattern: RegExp; generate: () => string }> = [
    { pattern: /birth|dob$|geboorte|geburt|naissance|nacimiento|nascita/i,
      generate: () => offset("addYears", -80, -18) },
    { pattern: /appoint|schedul|meeting|planned|planning|afspraak|gepland|termin$|rendez|cita$|appuntamento|deliver|levering|liefer|livraison|entrega|consegna/i,
      generate: () => offset("addDays", 1, 60) },
    { pattern: /expir|due|deadline|valid_?until|vervaldatum|verloop|verfall|f[aä]llig|[eé]ch[eé]ance|vencimiento|scadenza/i,
      generate: () => offset("addDays", 1, 365) },
    { pattern: /modif|chang|updat|gewijzigd|bijgewerkt|[aä]nder|aktualis|cambio|aggiorn|last_?login|last_?seen|laatste|letzte|dernier/i,
      generate: () => offset("addHours", -72, -1) },
    { pattern: /creat|registr|registered|aangemaakt|erstell|angelegt|cr[eé]ation|creaci[oó]n|creazione/i,
      generate: () => offset("addDays", -365, -1) },
    { pattern: /^(end|closed?|complet|finish)|einddatum|afgerond|abschluss|^ende|termina|termin[eé]/i,
      generate: () => offset("addDays", -30, 0) },
    { pattern: /^(start|begin)|startdat|ingangsdatum|^beginn|d[eé]but|inicio|inizio/i,
      generate: () => offset("addDays", -30, 30) },
];

function randomDateTimeExpression(fieldName: string): string {
    for (const { pattern, generate } of DATETIME_FIELD_PATTERNS) {
        if (pattern.test(fieldName)) return generate();
    }
    return offset("addDays", -365, 365);
}

function escapeMendixString(value: string): string {
    return value.replace(/'/g, "''");
}

export function randomValueExpression(attr: { name: string; typeName: string; enumerationValues?: string[]; fakerConfig?: FakerConfig }): string | null {
    const cfg = attr.fakerConfig;
    switch (attr.typeName) {
        case "DomainModels$StringAttributeType": {
            if (cfg?.stringLength) {
                return `'${escapeMendixString(faker.string.alphanumeric(cfg.stringLength))}'`;
            }
            return `'${escapeMendixString(fakerStringForField(attr.name))}'`;
        }
        case "DomainModels$IntegerAttributeType":
        case "DomainModels$LongAttributeType":
            return String(faker.number.int({ min: cfg?.minValue ?? 1, max: cfg?.maxValue ?? 99999 }));
        case "DomainModels$AutoNumberAttributeType":
            return null;
        case "DomainModels$DecimalAttributeType": {
            const digits = cfg?.fractionDigits ?? 2;
            return faker.number.float({ min: cfg?.minValue ?? 0.01, max: cfg?.maxValue ?? 9999.99, fractionDigits: digits }).toFixed(digits);
        }
        case "DomainModels$BooleanAttributeType":
            return String(faker.datatype.boolean());
        case "DomainModels$DateTimeAttributeType":
            return randomDateTimeExpression(attr.name);
        case "DomainModels$HashedStringAttributeType":
            return `'${escapeMendixString(faker.internet.password({ length: cfg?.stringLength ?? 12 }))}'`;
        case "DomainModels$EnumerationAttributeType": {
            if (attr.enumerationValues && attr.enumerationValues.length > 0) {
                return attr.enumerationValues[Math.floor(Math.random() * attr.enumerationValues.length)];
            }
            return null;
        }
        case "DomainModels$BinaryAttributeType":
            return null;
        default:
            return null;
    }
}

export function randomPrimitiveExpression(kind: string, fieldName = "", fakerConfig?: FakerConfig): string {
    const cfg = fakerConfig;
    switch (kind) {
        case "Boolean":  return String(faker.datatype.boolean());
        case "Integer":  return String(faker.number.int({ min: cfg?.minValue ?? 1, max: cfg?.maxValue ?? 99999 }));
        case "Decimal": {
            const digits = cfg?.fractionDigits ?? 2;
            return faker.number.float({ min: cfg?.minValue ?? 0.01, max: cfg?.maxValue ?? 9999.99, fractionDigits: digits }).toFixed(digits);
        }
        case "String": {
            if (cfg?.stringLength) return `'${escapeMendixString(faker.string.alphanumeric(cfg.stringLength))}'`;
            return `'${escapeMendixString(faker.lorem.word())}'`;
        }
        case "DateTime": return randomDateTimeExpression(fieldName);
        default:         return "''";
    }
}
