import flightsImage from "@/assets/featured-flights.jpg";
import hotelsImage from "@/assets/featured-hotels.jpg";
import visaImage from "@/assets/featured-visa.jpg";
import policeImage from "@/assets/featured-police-certificate.jpg";
import proofOfFundsImage from "@/assets/featured-proof-of-funds.jpg";
import travellerImage from "@/assets/hero-traveller.jpg";

/** Background photos for the service pages the home page links to. */
export const serviceImages = {
  flights: flightsImage,
  hotels: hotelsImage,
  visa: visaImage,
  police: policeImage,
  proofOfFunds: proofOfFundsImage,
  traveller: travellerImage,
};

/** Photo for the request form, picked by the service being requested. */
export function requestImage(service?: string): string {
  switch (service) {
    case "proof-of-funds":
      return proofOfFundsImage;
    case "police-character-certificate":
      return policeImage;
    case "flights":
      return flightsImage;
    case "hotels":
      return hotelsImage;
    default:
      return visaImage;
  }
}
