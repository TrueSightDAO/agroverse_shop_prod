/**
 * Checkout Shipping Calculator
 * Calculates and displays shipping rates on checkout page
 */

(function() {
  'use strict';

  var config = window.AGROVERSE_CONFIG || {};
  var shippingRatesCache = null;
  var lastAddressHash = null;

  /**
   * Calculate shipping rates based on cart and address
   */
  function calculateShippingRates(shippingAddress) {
    // Update cart weights before calculating (fixes legacy cart items)
    if (window.Cart && window.Cart.updateWeights) {
      window.Cart.updateWeights();
    }
    
    var cart = window.Cart ? window.Cart.getCart() : null;
    if (!cart || !cart.items || cart.items.length === 0) {
      return;
    }

    // Check if address is complete
    if (!shippingAddress || !shippingAddress.address || !shippingAddress.city || 
        !shippingAddress.state || !shippingAddress.zip) {
      updateShippingDisplay(null, 'Enter your complete address to see shipping options');
      return;
    }

    // Create address hash to avoid unnecessary API calls
    var addressHash = shippingAddress.address + shippingAddress.city + 
                     shippingAddress.state + shippingAddress.zip;
    
    if (addressHash === lastAddressHash && shippingRatesCache) {
      updateShippingDisplay(shippingRatesCache);
      return;
    }

    // Show loading
    updateShippingDisplay(null, 'Calculating shipping...');

    var scriptUrl = config.googleScriptUrl;
    var importerOrigin = config.shippingRatesApiOrigin;
    var tryImporter = importerOrigin && String(importerOrigin).indexOf('YOUR_') === -1;

    // Calculate total weight from cart
    var totalWeightOz = 0;
    for (var i = 0; i < cart.items.length; i++) {
      var item = cart.items[i];
      var itemWeight = parseFloat(item.weight) || 0;
      var quantity = parseInt(item.quantity) || 1;
      totalWeightOz += itemWeight * quantity;
    }
    
    // Add base box weight and per-item packaging (matching Google App Script calculation)
    var baseBoxWeight = 11.5; // Base box weight in oz
    var perItemWeight = 0.65; // Per-item packaging in oz
    var totalQuantity = 0;
    for (var j = 0; j < cart.items.length; j++) {
      totalQuantity += parseInt(cart.items[j].quantity) || 1;
    }
    var packageWeightOz = baseBoxWeight + (perItemWeight * totalQuantity);
    totalWeightOz += packageWeightOz;

    function fetchRatesFromImporter(origin) {
      var p = new URLSearchParams();
      p.append('weightOz', totalWeightOz.toFixed(2));
      p.append('environment', config.environment || 'production');
      p.append('shippingAddress', JSON.stringify(shippingAddress));
      var url = String(origin).replace(/\/?$/, '') + '/agroverse_shop/shipping_rates?' + p.toString();
      return fetch(url, { method: 'GET' }).then(function(response) {
        if (response.ok) {
          return response.json();
        }
        // A 4xx that describes its own error is a definitive answer, not an outage.
        // Resolve with the body so the caller can surface it without a second opinion.
        if (response.status >= 400 && response.status < 500) {
          return response.json().then(function(body) {
            if (body && body.status === 'error') {
              return body;
            }
            throw new Error('HTTP ' + response.status);
          }, function() {
            throw new Error('HTTP ' + response.status);
          });
        }
        // 5xx / gateway: the rates are genuinely unknown, so let GAS be a second opinion.
        throw new Error('HTTP ' + response.status);
      });
    }

    function fetchRatesFromGas(url) {
      var params = new URLSearchParams();
      params.append('action', 'calculateShippingRates');
      params.append('environment', config.environment || 'production');
      params.append('weightOz', totalWeightOz.toFixed(2));
      params.append('shippingAddress', JSON.stringify(shippingAddress));
      return fetch(url + '?' + params.toString(), { method: 'GET' }).then(function(response) {
        return response.json();
      });
    }

    function fallbackToGas() {
      if (!scriptUrl || scriptUrl.includes('YOUR_')) {
        updateShippingDisplay(null, 'Shipping calculator not configured');
        return Promise.resolve(null);
      }
      return fetchRatesFromGas(scriptUrl);
    }

    var importerPromise = tryImporter
      ? fetchRatesFromImporter(importerOrigin)
      : Promise.resolve(null);

    importerPromise
      .then(function(data) {
        if (data && data.status === 'success' && data.rates && data.rates.length > 0) {
          shippingRatesCache = data.rates;
          lastAddressHash = addressHash;
          updateShippingDisplay(data.rates);
          return null;
        }
        if (data && data.status === 'error') {
          // A definitive answer, not an outage. GAS shares the same EasyPost backend
          // and fails identically, so escalating only bought ~2.8s before this error.
          updateShippingDisplay(null, data.error || 'Unable to calculate shipping rates for this address.');
          return null;
        }
        return fallbackToGas();
      })
      .catch(function(error) {
        // Transport failure, 5xx, or an unparseable body: we genuinely do not know
        // the rates, so a second opinion from GAS is legitimate.
        console.warn('Shipping rates from the DAO stack unavailable, falling back to GAS:', error);
        return fallbackToGas();
      })
      .then(function(gasData) {
        if (!gasData) {
          return;
        }
        if (gasData.status === 'success' && gasData.rates && gasData.rates.length > 0) {
          shippingRatesCache = gasData.rates;
          lastAddressHash = addressHash;
          updateShippingDisplay(gasData.rates);
        } else {
          updateShippingDisplay(null, gasData.error || 'Unable to calculate shipping rates');
        }
      })
      .catch(function(error) {
        console.error('Error calculating shipping:', error);
        updateShippingDisplay(null, 'Error calculating shipping. Please try again.');
      });
  }

  /**
   * Update checkout submit button state
   */
  function updateSubmitButtonState(enabled, message) {
    var submitButton = document.getElementById('checkout-submit');
    var submitNote = document.getElementById('checkout-submit-note');
    
    if (submitButton) {
      submitButton.disabled = !enabled;
      if (enabled) {
        submitButton.style.opacity = '1';
        submitButton.style.cursor = 'pointer';
      } else {
        submitButton.style.opacity = '0.6';
        submitButton.style.cursor = 'not-allowed';
      }
    }
    
    if (submitNote) {
      submitNote.textContent = message || (enabled ? '' : 'Select a shipping option to continue.');
      submitNote.style.display = enabled ? 'none' : 'block';
    }
  }

  /**
   * Update shipping display on page with selectable options
   */
  function updateShippingDisplay(rates, message) {
    var shippingEstimate = document.getElementById('shipping-estimate');
    var shippingRatesContainer = document.getElementById('shipping-rates');
    var shippingStep = document.getElementById('checkout-shipping-step');

    if (!shippingEstimate || !shippingRatesContainer) {
      return;
    }

    if (shippingStep) {
      shippingStep.classList.toggle('is-loading', message === 'Calculating shipping...');
    }

    if (message) {
      shippingEstimate.textContent = message;
      shippingRatesContainer.innerHTML = '';
      // Clear selected shipping option and disable submit button
      if (window.CheckoutShippingCalculator) {
        window.CheckoutShippingCalculator.setSelectedRate(null);
      }
      var disabledNote = message === 'Calculating shipping...'
        ? 'Loading shipping options…'
        : 'Complete your address to load shipping options.';
      updateSubmitButtonState(false, disabledNote);
      if (message === 'Calculating shipping...' && shippingStep && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 768px)').matches) {
        shippingStep.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      return;
    }

    if (!rates || rates.length === 0) {
      if (shippingStep) {
        shippingStep.classList.remove('is-loading');
      }
      shippingEstimate.textContent = 'No shipping options available';
      shippingRatesContainer.innerHTML = '';
      // Clear selected shipping option and disable submit button
      if (window.CheckoutShippingCalculator) {
        window.CheckoutShippingCalculator.setSelectedRate(null);
      }
      updateSubmitButtonState(false, 'No shipping options available. Please contact us for assistance.');
      return;
    }

    // Find cheapest rate (default selection)
    var cheapestRate = rates[0];
    for (var i = 1; i < rates.length; i++) {
      if (rates[i].amount < cheapestRate.amount) {
        cheapestRate = rates[i];
      }
    }

    // Update estimate text
    shippingEstimate.textContent = 'Select shipping option:';
    shippingEstimate.style.color = '';
    shippingEstimate.style.fontWeight = '';
    if (shippingStep) {
      shippingStep.classList.remove('is-loading');
    }

    // Display selectable shipping options as radio buttons
    var ratesHtml = '<div class="shipping-options" style="margin-top: 0.75rem;">';
    for (var j = 0; j < rates.length; j++) {
      var rate = rates[j];
      var isCheapest = rate.id === cheapestRate.id;
      var isChecked = isCheapest ? ' checked' : '';
      var optionClass = isCheapest ? ' shipping-option-selected' : '';
      
      ratesHtml += '<label class="shipping-option' + optionClass + '" data-rate-id="' + rate.id + '">' +
        '<input type="radio" name="shipping-option" value="' + rate.id + '"' + isChecked + 
        ' data-rate-amount="' + rate.amount + '" data-rate-name="' + rate.name + '">' +
        '<div class="shipping-option-details">' +
          '<div class="shipping-option-name">' + rate.name + '</div>' +
          '<div class="shipping-option-info">' +
            '<span class="shipping-option-price">$' + rate.amount.toFixed(2) + '</span>' +
            '<span class="shipping-option-delivery">' + rate.deliveryDays + '</span>' +
          '</div>' +
        '</div>' +
      '</label>';
    }
    ratesHtml += '</div>';
    
    shippingRatesContainer.innerHTML = ratesHtml;

    // Set default selection (cheapest)
    if (window.CheckoutShippingCalculator) {
      window.CheckoutShippingCalculator.setSelectedRate(cheapestRate);
    }
    
    // Enable submit button since we have rates and a default selection
    updateSubmitButtonState(true);

    // Add event listeners to radio buttons
    var radioButtons = shippingRatesContainer.querySelectorAll('input[type="radio"]');
    for (var k = 0; k < radioButtons.length; k++) {
      radioButtons[k].addEventListener('change', function() {
        var selectedId = this.value;
        var selectedRate = null;
        for (var m = 0; m < rates.length; m++) {
          if (rates[m].id === selectedId) {
            selectedRate = rates[m];
            break;
          }
        }
        if (selectedRate && window.CheckoutShippingCalculator) {
          window.CheckoutShippingCalculator.setSelectedRate(selectedRate);
        }
        
        // Track GA4 add_shipping_info event
        if (selectedRate && window.trackAddShippingInfo && window.Cart) {
          var cart = window.Cart.getCart();
          if (cart) {
            var shippingTier = selectedRate.service || 'standard';
            window.trackAddShippingInfo(cart, shippingTier);
          }
        }
        
        // Update visual selection
        var labels = shippingRatesContainer.querySelectorAll('.shipping-option');
        for (var n = 0; n < labels.length; n++) {
          labels[n].classList.remove('shipping-option-selected');
        }
        if (this.closest('.shipping-option')) {
          this.closest('.shipping-option').classList.add('shipping-option-selected');
        }
        
        // Ensure submit button is enabled when option is selected
        updateSubmitButtonState(true);
      });
    }
  }

  /**
   * Get shipping address from form
   */
  function getShippingAddressFromForm() {
    var form = document.getElementById('checkout-form');
    if (!form) {
      return null;
    }

    var addressInput = form.querySelector('[name="address"]');
    var cityInput = form.querySelector('[name="city"]');
    var stateInput = form.querySelector('[name="state"]');
    var zipInput = form.querySelector('[name="zip"]');
    var countryInput = form.querySelector('[name="country"]');

    if (!addressInput || !cityInput || !stateInput || !zipInput) {
      return null;
    }

    return {
      address: addressInput.value.trim(),
      city: cityInput.value.trim(),
      state: stateInput.value.trim(),
      zip: zipInput.value.trim(),
      country: countryInput ? (countryInput.value || 'US') : 'US'
    };
  }

  /**
   * Initialize shipping calculator
   */
  function initShippingCalculator() {
    var form = document.getElementById('checkout-form');
    if (!form) {
      return;
    }

    // Listen for address changes
    var addressInputs = form.querySelectorAll('[name="address"], [name="city"], [name="state"], [name="zip"]');
    for (var i = 0; i < addressInputs.length; i++) {
      addressInputs[i].addEventListener('blur', function() {
        var address = getShippingAddressFromForm();
        if (address && address.address && address.city && address.state && address.zip) {
          // Debounce - wait a bit after user stops typing
          setTimeout(function() {
            calculateShippingRates(address);
          }, 500);
        }
      });

      addressInputs[i].addEventListener('input', function() {
        // Clear cache when address changes
        lastAddressHash = null;
        shippingRatesCache = null;
      });
    }

    // Also check on page load if address is already filled (from saved data)
    setTimeout(function() {
      var address = getShippingAddressFromForm();
      if (address && address.address && address.city && address.state && address.zip) {
        calculateShippingRates(address);
      }
    }, 1000);
  }

  // Initialize when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initShippingCalculator);
  } else {
    initShippingCalculator();
  }
  
  // Initialize submit button as disabled
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() {
      updateSubmitButtonState(false, 'Complete your address to load shipping options.');
    });
  } else {
    updateSubmitButtonState(false, 'Complete your address to load shipping options.');
  }

  // Store selected shipping rate
  var selectedShippingRate = null;

  /**
   * Set the selected shipping rate
   */
  function setSelectedRate(rate) {
    selectedShippingRate = rate;
    // Trigger custom event for other scripts to listen
    var event = new CustomEvent('shippingRateSelected', {
      detail: { rate: rate }
    });
    document.dispatchEvent(event);
  }

  /**
   * Get the selected shipping rate
   */
  function getSelectedRate() {
    return selectedShippingRate;
  }

  // Export for external use
  window.CheckoutShippingCalculator = {
    calculate: calculateShippingRates,
    getAddress: getShippingAddressFromForm,
    setSelectedRate: setSelectedRate,
    getSelectedRate: getSelectedRate,
    updateSubmitButton: updateSubmitButtonState
  };

})();

